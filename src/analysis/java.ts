import type { SyntaxNode } from '@lezer/common'
import type { Proof } from '../model'
import type { Facts, Define } from './parse'
import type { Linker } from './build'
import type { Schema, MappedQuery } from './database'
import {
  children,
  enclosing,
  single,
  testFile,
  type SourceFile,
  type Sources,
  type Applications,
} from './source'

function annotations(n: SyntaxNode) {
  return children(n.getChild('Modifiers')).filter((x) =>
    ['Annotation', 'MarkerAnnotation'].includes(x.name),
  )
}
function imports(root: SyntaxNode, read: (n: SyntaxNode | null) => string) {
  const paths = new Map<string, SyntaxNode>()
  for (const n of root.getChildren('ImportDeclaration')) {
    const spec = read(n.getChild('ScopedIdentifier'))
    if (spec && !read(n).includes('*')) paths.set(spec, n)
  }
  return paths
}
const web = 'org.springframework.web.bind.annotation.'
const readPath = (raw: string) =>
  raw.match(/^@\w+(?:\(\s*(?:(?:value|path)\s*=\s*)?"(\/?[^"\\]*)"\s*\))?$/)?.[1] ??
  (/^@\w+$/.test(raw) ? '' : undefined)

export function javaDeclarations(path: string, text: string, facts: Facts, define: Define) {
  const read = (n: SyntaxNode | null) => (n ? text.slice(n.from, n.to) : '')
  const tree = facts.tree!,
    line = (n: SyntaxNode) => facts.lineAt(n.from)
  const imported = imports(tree.topNode, read)
  tree.iterate({
    enter(ref) {
      if (
        ![
          'ClassDeclaration',
          'EnumDeclaration',
          'InterfaceDeclaration',
          'RecordDeclaration',
          'MethodDeclaration',
        ].includes(ref.name)
      )
        return
      const n = ref.node
      const name = read(n.getChild('Definition'))
      const method = n.name === 'MethodDeclaration'
      let route = false
      const parent = n.parent?.parent
      if (method && parent?.name === 'ClassDeclaration') {
        const controller = annotations(parent).find((a) => read(a) === '@RestController')
        const at = single(
          annotations(n).filter((a) => /^@(Get|Post|Patch|Put|Delete)Mapping\b/.test(read(a))),
        )
        const base = annotations(parent).find((a) => read(a).startsWith('@RequestMapping'))
        const prefix = base ? readPath(read(base)) : '',
          suffix = at && readPath(read(at))
        const key = at && read(at.getChild('Identifier'))
        if (
          controller &&
          at &&
          key &&
          name &&
          suffix !== undefined &&
          prefix !== undefined &&
          imported.has(web + 'RestController') &&
          imported.has(web + key) &&
          (!base || imported.has(web + 'RequestMapping'))
        ) {
          const url = ('/' + prefix + '/' + suffix).replace(/\/+/g, '/')
          if (!/[?#*$]/.test(url)) {
            const refs = [{ file: path, line: line(controller), label: 'Spring REST controller' }]
            if (base) refs.push({ file: path, line: line(base), label: 'Controller request mapping' })
            facts.routes.push({
              line: line(at),
              method: key.replace(/Mapping$/, '').toUpperCase(),
              url,
              owner: name,
              refs,
            })
            route = true
          }
        }
      }
      define(
        name,
        route ? 'route' : method ? 'method' : n.name === 'InterfaceDeclaration' ? 'type' : 'class',
        line(n),
        facts.lineAt(n.to - 1),
      )
    },
  })
}

type Unit = { f: SourceFile; pkg: string; imports: Map<string, SyntaxNode>; classes: SyntaxNode[] }

// Resolve fully qualified Java imports inside the same application. A class
// name alone or a method called findById is insufficient evidence of JPA.
export function javaLinks(files: Sources, apps: Applications, link: Linker) {
  const units: Unit[] = [],
    types = new Map<string, Unit[]>()
  const schemas: Schema[] = [],
    queries: MappedQuery[] = []
  const tables = new Map<SyntaxNode, Schema>()
  for (const f of files.values()) {
    if (f.file.lang !== 'Java' || !f.facts.tree) continue
    const root = f.facts.tree.topNode
    const pkg = f.read(
      root.getChild('PackageDeclaration')?.getChild('ScopedIdentifier') ||
        root.getChild('PackageDeclaration')?.getChild('Identifier'),
    )
    const classes = children(root).filter((c) =>
      ['ClassDeclaration', 'InterfaceDeclaration', 'RecordDeclaration', 'EnumDeclaration'].includes(
        c.name,
      ),
    )
    const unit = { f, pkg, classes, imports: imports(root, f.read) }
    units.push(unit)
    for (const cls of classes) {
      const key = pkg + '.' + f.read(cls.getChild('Definition'))
      types.set(key, [...(types.get(key) || []), unit])
      const persistence = ['jakarta.persistence.', 'javax.persistence.'].some(
        (p) => unit.imports.has(p + 'Table') && unit.imports.has(p + 'Entity'),
      )
      const entity = annotations(cls).find((a) => f.read(a) === '@Entity')
      const table = annotations(cls).find((a) => f.read(a).startsWith('@Table('))
      const name = table && f.read(table).match(/^@Table\(\s*name\s*=\s*"(\w+)"\s*\)$/)?.[1]
      if (!cls.getChild('Definition') || !persistence || !entity || !name || !table) continue
      const schema: Schema = {
        file: f,
        mapper: 'Spring Data JPA',
        refs: [f.proof(entity, 'JPA entity'), f.proof(cls.getChild('Definition')!, 'Entity class')],
        def: {
          type: 'table',
          name,
          start: f.line(table),
          end: f.facts.lineAt(cls.to - 1),
          detail: 'JPA · ' + name,
        },
      }
      tables.set(cls, schema)
      schemas.push(schema)
    }
  }
  function resolve(u: Unit, key: string) {
    const local = (types.get(key) || []).filter((t) => testFile(u.f.path) || !testFile(t.f.path))
    return single(apps.local(u.f.path, local, (t) => t.f.path))
  }
  function imported(u: Unit, name: string, refs: Proof[]) {
    const spec = single([...u.imports.keys()].filter((k) => k.endsWith('.' + name)))
    const target = resolve(u, spec || u.pkg + '.' + name)
    if (!target) return
    const cls = single(target.classes.filter((c) => target.f.read(c.getChild('Definition')) === name))
    if (!cls) return
    if (spec) refs.push(u.f.proof(u.imports.get(spec)!, 'Type import'))
    return { target, cls }
  }
  for (const u of units) {
    const { f } = u
    for (const [key, at] of u.imports) {
      const target = resolve(u, key)
      if (target) link(f.file, target.f.file, 'imports', 'imports', f.path, f.line(at))
    }
    if (!u.imports.has('org.springframework.beans.factory.annotation.Autowired')) continue
    for (const cls of u.classes) {
      const body = cls.getChild('ClassBody')
      if (!body) continue
      for (const field of body.getChildren('FieldDeclaration')) {
        if (!annotations(field).some((a) => f.read(a) === '@Autowired')) continue
        const name = f.read(field.getChild('VariableDeclarator')?.getChild('Definition'))
        const type = f.read(field.getChild('TypeName'))
        const refs = [f.proof(field, 'Injected repository')]
        const repo = type && imported(u, type, refs)
        if (!name || !repo || repo.cls.name !== 'InterfaceDeclaration') continue
        const api = repo.cls
          .getChild('ExtendsInterfaces')
          ?.getChild('InterfaceTypeList')
          ?.getChild('GenericType')
        if (!api) continue
        const library = repo.target.f.read(api.getChild('TypeName'))
        if (
          ![
            'org.springframework.data.repository.CrudRepository',
            'org.springframework.data.jpa.repository.JpaRepository',
          ].some((key) => key.endsWith('.' + library) && repo.target.imports.has(key))
        )
          continue
        const model = repo.target.f.read(api.getChild('TypeArguments')?.getChild('TypeName'))
        refs.push(repo.target.f.proof(api, 'Repository entity type'))
        const entity = model && imported(repo.target, model, refs)
        if (!entity) continue
        const table = tables.get(entity.cls)
        if (!table) continue
        const actions: Record<string, string> = {
          findById: 'SELECT',
          findAll: 'SELECT',
          count: 'SELECT',
          existsById: 'SELECT',
          save: 'SAVE',
          delete: 'DELETE',
          deleteById: 'DELETE',
        }
        for (const call of f.all('MethodInvocation')) {
          const method = enclosing(call, 'MethodDeclaration')
          if (!method || method.parent?.from !== body.from || f.read(call.firstChild) !== name) continue
          if (
            method
              .getChild('FormalParameters')
              ?.getChildren('FormalParameter')
              .some((p) => f.read(p.getChild('Definition')) === name) ||
            f
              .all('LocalVariableDeclaration')
              .some(
                (v) =>
                  v.from > method.from &&
                  v.from < call.from &&
                  f.read(v.getChild('VariableDeclarator')?.getChild('Definition')) === name,
              )
          )
            continue
          const action = f.read(call.getChild('MethodName'))
          if (
            !Object.hasOwn(actions, action) ||
            repo.cls
              .getChild('InterfaceBody')
              ?.getChildren('MethodDeclaration')
              .some((n) => repo.target.f.read(n.getChild('Definition')) === action)
          )
            continue
          const line = f.line(call)
          queries.push({
            file: f,
            table,
            refs,
            query: {
              name: table.def.name,
              operation: actions[action],
              line,
              executeLine: line,
              statementLine: line,
              executor: name + '.' + action,
            },
          })
        }
      }
    }
  }
  return { queries, schemas }
}
