import { test } from 'node:test'
import assert from 'node:assert/strict'
import { buildModel } from '../src/analysis/build'
import type { Model } from '../src/model'

const scan = (files: Record<string, string>) =>
  buildModel({ title: 'Catalog', inputs: Object.entries(files).map(([path, text]) => ({ path, text })) })
const symbol = (m: Model, name: string) =>
  [...m.items.values()].find((s) => s.kind === 'symbol' && s.name === name)
const edge = (m: Model, from: string, to: string, line: number) =>
  m.links.some((r) => r.from.endsWith(from) && r.to.endsWith(to) && r.evidence?.line === line)

test('Go receiver and package calls resolve over files without crossing packages or local bindings', () => {
  const m = scan({
    'server/new.go':
      'package server\ntype App struct{}\nfunc New() *App {return &App{}}\nfunc (a *App) Serve(){a.Start()}',
    'server/default.go':
      'package server\nfunc Default() *App {\n return New()\n}\nfunc (a *App) Start(){}\nfunc local(New func()){ New() }',
    'server/mock_test.go': 'package server\nfunc New(){}',
    'server/cmd/client.go': 'package server\nfunc Caller(){ New() }',
    'server/other.go': 'package other\nfunc Other(){ New() }',
  })
  assert.ok(edge(m, '#Default', '#New', 3))
  assert.ok(edge(m, '#App.Serve', '#App.Start', 4))
  assert.ok(!m.links.some((l) => ['#local', '#Caller', '#Other'].some((s) => l.from.endsWith(s))))
})
test('Ruby module and class source spans, relative requires and local methods ignore examples', () => {
  const m = scan({
    'lib/report.rb':
      "require 'report/section'\nrequire_relative 'report/data'\n# class Ghost\nmodule Report\n  class Template\n    def render(x)\n      format(x)\n    end\n    def format(x)\n      puts 'def ghost()'\n    end\n  end\nend",
    'lib/report/data.rb': 'class Data\nend',
    'lib/report/section.rb': 'class Section\nend',
  })
  assert.deepEqual(symbol(m, 'Template')?.span, { start: 5, end: 12 })
  assert.ok(!symbol(m, 'Ghost') && !symbol(m, 'ghost'))
  assert.ok(edge(m, 'file:lib/report.rb', 'section.rb', 1))
  assert.ok(edge(m, 'file:lib/report.rb', 'data.rb', 2))
  assert.ok(edge(m, '#render', '#format', 7))
})
test('Dart declarations and constructor calls follow explicit relative or local package imports', () => {
  const m = scan({
    'a/pubspec.yaml': 'name: demo',
    'a/lib/main.dart':
      "import 'package:demo/widgets.dart';\nimport 'card.dart';\nvoid main(){\n runApp(const MyApp());\n}\nclass MyApp extends StatelessWidget {\n Widget build(Context c){\n   return Card(child: View());\n }\n}\n/* class Ghost {} */",
    'a/lib/widgets.dart': 'class View {}',
    'a/lib/card.dart': 'class Card {}',
    'b/lib/widgets.dart': 'class View {}',
  })
  assert.deepEqual(symbol(m, 'MyApp')?.span, { start: 6, end: 10 })
  assert.ok(edge(m, '#main', '#MyApp', 4))
  assert.ok(edge(m, '#build', 'a/lib/widgets.dart#View', 8))
  assert.ok(edge(m, '#build', 'a/lib/card.dart#Card', 8))
  assert.ok(!symbol(m, 'Ghost'))
})
test('Terraform references stay inside a module, ignoring quoted text and heredocs', () => {
  const m = scan({
    'main.tf':
      'resource "cloud_net" "vpc" {\n name = var.name\n}\nlocals {\n vpc_id=cloud_net.vpc.id\n}\nresource "cloud_subnet" "public" {\n id=local.vpc_id\n tag="var.unused"\n # thing=var.unused\n desc=<<-EOT\n var.unused\n EOT\n}',
    'variables.tf': 'variable "name" {}\nvariable "unused" {}',
    'examples/main.tf': 'variable "name" {}\nmodule "root" {\n source=".."\n name=var.name\n}',
  })
  assert.ok(edge(m, '#cloud_net.vpc', 'variables.tf#var.name', 2))
  assert.ok(edge(m, '#local.vpc_id', '#cloud_net.vpc', 5))
  assert.ok(edge(m, '#cloud_subnet.public', '#local.vpc_id', 8))
  assert.ok(edge(m, 'file:examples/main.tf', 'file:main.tf', 3))
  assert.ok(edge(m, '#module.root', 'examples/main.tf#var.name', 4))
  assert.ok(!m.links.some((l) => l.to.endsWith('unused')))
  assert.equal(m.journeys.length, 0)
})
test('literal C++ includes and PHP use statements require a unique local definition', () => {
  const m = scan({
    'src/io.cc': '#include "pkg/io.h"\n#include "unavailable.h"\nnamespace detail {\n}',
    'include/pkg/io.h': '// no source outside this project',
    'app/Label.php': '<?php\nnamespace App;\nuse Data\\Factory;\n// use Data\\Ghost;\nclass Label {}',
    'db/Factory.php': '<?php\nnamespace Data;\nclass Factory {}',
    'db/Ghost.php': '<?php\nnamespace Data;\nclass Ghost {}',
  })
  assert.ok(edge(m, 'src/io.cc', 'include/pkg/io.h', 1))
  assert.ok(edge(m, 'app/Label.php', 'db/Factory.php', 3))
  assert.ok(!m.links.some((l) => l.to.endsWith('db/Ghost.php')))
})

test('Ruby private methods keep the enclosing class open until its own end', () => {
  const m = scan({
    'lib/view.rb':
      'module Pages\n  class Template\n    private def helper\n      true\n    end\n    def render\n      helper()\n    end\n  end\nend',
  })
  assert.deepEqual(symbol(m, 'Template')?.span, { start: 2, end: 9 })
  assert.deepEqual(symbol(m, 'helper')?.span, { start: 3, end: 5 })
  assert.deepEqual(symbol(m, 'render')?.span, { start: 6, end: 8 })
})
