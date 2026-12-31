# Stack to Source

**Zoom from an entire software system to a single line of code on one continuous map.**

Point at a service and scroll. Its folders, files, functions and source appear in place. Follow a connection to see where a request goes, then zoom back out to see how that code fits into the application. Everything runs locally.

[Start and stop](#start-and-stop) · [Try the demo](#try-the-demo) · [Map a repository](#map-a-repository) · [License](#license)

![An overview of Orbit Store with Nginx, a web client, an API, PostgreSQL and Redis](docs/overview.png)

## Start and stop

Use Git and Node.js 24 LTS with npm. The commands below work in a Linux shell, including Ubuntu on WSL 2. The npm commands are also available from PowerShell.

```sh
git clone https://github.com/maimedlord/stack-to-source.git
cd stack-to-source
npm ci --ignore-scripts
npm run build
npm start
```

Open [the local map](http://127.0.0.1:4173/) in a browser. The viewer starts with Orbit Store, an example application with 18 files and three guided feature paths. It needs no cloud account, API key, database or running copy of the application you want to explore. Press **Ctrl+C** in the server terminal to stop it.

On Linux or WSL, `./start.sh` also works directly after cloning. It installs missing dependencies, builds when needed and starts the viewer. Use `./start.sh --stop` to stop that instance from another terminal. If the default port is busy, use `./start.sh --port 4174` and `./start.sh --stop --port 4174`.

## Try the demo

1. Point at **API server → services → inventory.py** and scroll in. Keep the pointer over the file. The SQL that updates stock becomes readable inside `reserve_stock`.
2. Under **Connections here**, follow `checkout` to its caller or `products` to the corresponding database table. Click a connection to inspect the lines that explain it.
3. Press **F** to fit the whole map. Select **Checkout → Start path**. Press **]** to follow the cart through the proxy and backend to the order record. Press **[** to go back.
4. Open the project menu and select **Explore this app**. Search for `readBrowserFiles` to see how Stack to Source reads a folder.

![The same map zoomed into reserve_stock, with its caller and the products table beside the code](docs/source.png)

The example in `examples/marketplace` is designed for reading. Its starting layout and three tours are curated. Opening that directory as a new repository uses the same automatic layout and analysis as any other project.

## Map a repository

### Choose files in the browser

Select **Open repository → Choose a folder** and choose a project or subtree. The browser may use the word *upload* in its permission prompt. The viewer reads the selected files locally in your tab and does not upload them or execute their contents.

- Use **Attach configuration** to add files outside the repository, such as a systemd unit, an Nginx proxy configuration or PostgreSQL and Redis settings. Compose files inside the repository are recognized automatically.
- Select a folder and choose **Map as service** to give it a name, role and port. Add a connection from the inspector if the analyzer missed one.
- Use **+** next to **Feature paths** to save a walk across files, functions and services.

Browser selections are snapshots. Reopen the folder to load changes or after refreshing the page. The project menu keeps recent selections in memory for the session. Handwritten labels, connections and feature paths are stored in this browser's local storage for the viewer address and project identity. These may include file paths and symbol names. Clearing site data removes the annotations. The viewer does not put source file contents into local storage.

### Start with a repository and external service files

From the checkout, after building, try this example in a Linux shell.

```sh
npm start -- --port 4174 --repo ./examples/marketplace/api \
  --config ./examples/marketplace/nginx/nginx.conf \
  --config ./examples/marketplace/postgres/postgresql.conf
```

Open [the map on port 4174](http://127.0.0.1:4174/). Replace the example paths with your own. Repeat `--config` as needed. Paths must be readable from the operating system running the viewer. In WSL, use Linux paths inside that distribution or select an accessible folder through your Windows browser. Reload the page to rescan files supplied at launch.

**Private code** — The viewer listens on `127.0.0.1`. The server takes file paths from its launch arguments. Other processes on your computer can read a project served this way while the viewer runs. Keep the port local and stop the viewer when you finish. The browser picker is a good choice when you want the selected files to stay in the tab.

## Navigation

| Action | Control |
| --- | --- |
| Zoom around the pointer | Scroll or pinch |
| Pan | Drag or use the arrow keys |
| Inspect a component, line or connection | Click |
| Focus a component | Double-click |
| Search services, routes, files and symbols | **Ctrl+K** or **/** |
| Zoom in or out | **+** or **−** |
| Fit the system | **F** or **0** |
| Revisit a view | **Alt+←** or **Alt+→** |
| Step through a feature | **[** or **]** |
| Clear a selection or close a panel | **Esc** |

The Explorer and breadcrumbs track your position. The minimap shows the area in view. Change connection visibility from the **Connections** menu. The **?** button also opens the [illustrated guide](http://127.0.0.1:4173/guide).

## How to read the map

The directory tree supplies the hierarchy. A browser worker parses source and configuration files to infer services and relationships. Connections are grouped at a distance. Select a line or its label to inspect supporting references.

- Python and JavaScript/TypeScript have the most detailed support for declarations, imports and calls. The analyzer also looks for HTTP routes, literal request paths, SQL tables and queries, proxy targets, service settings and Compose dependencies.
- Feature paths give a reading order. Stack to Source does not trace live requests. Generated routes, runtime configuration, ambiguous names and dynamic calls can lead to missing or incorrect links. Check the evidence before depending on a connection.
- A map can include up to **3,500 supported files**, **512 KiB per file** and **24 MiB combined**. For a large repository, try one subtree at a time.
- The importer skips hidden entries, common dependency and build directories, binary files and common secret filenames. Credentials embedded in readable source or configuration can still appear. Check what is visible before sharing your screen or screenshots.

## Development

After installing dependencies, run `npm run dev` for the Vite server at [127.0.0.1 on port 5175](http://127.0.0.1:5175/). This mode supports the built-in projects and browser picker. Use the production server for `--repo` and `--config`.

```sh
npm test
npm run build
npx playwright install chromium
npm run verify
```

`npm run verify` runs the analysis and layout tests, type checks, production build and Chromium browser tests. The browser tests use ports 47173 and 47174. On a fresh Linux installation, Chromium may require additional system libraries.

| Area | Source |
| --- | --- |
| File selection and worker coordination | `src/workspace.ts` |
| Language parsing, service detection and links | `src/analysis/` |
| Map geometry, zoom and drawing | `src/model.ts` and `src/map/` |
| Explorer, inspector and source reader | `src/main.tsx` and `src/ui/` |
| Local server, file scanning and launcher | `server.mjs` and `start.sh` |
| Example code and guided paths | `examples/marketplace/` and `src/sample.ts` |
| Automated checks | `tests/` |

When reporting a problem, use a small reproducible example with invented data. Remove private paths, source code, tokens and credentials from screenshots and reports.

## License

Stack to Source is **source-available** under the [Stack to Source License 1.0](LICENSE). You can use it at work, modify it and share it for free with attribution. You can earn money from work you do with the app. You may not monetize the app itself or a fork, including through paid hosting or paid features.

Credit [Stack to Source by maimedlord and contributors](https://github.com/maimedlord/stack-to-source) when sharing a copy or hosting a version. Third-party libraries, fonts and icons retain their own licenses. The build generates [third-party notices](http://127.0.0.1:4173/third-party-notices.txt) in `dist/third-party-notices.txt`.
