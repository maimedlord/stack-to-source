# Stack to Source

**Zoom from an entire software system to a single line of code on one continuous map.**

Created by [Alex Haas (@maimedlord)](https://github.com/maimedlord) · [Professional inquiries](#about-the-creator)

Point at a service and scroll to reveal its folders, files, functions and source in place. Follow a request to the database, then zoom back out to see how the code fits into the application. Stack to Source analyzes your files locally.

**[Watch the Parcel Harbor walkthrough on YouTube (6:57)](https://youtu.be/2LROQz5KriY)**

Follow **Place order** from Next.js through FastAPI to PostgreSQL. Try adaptive zoom and autoplay, then see how a manually saved feature path connects the outbox, RabbitMQ and a shipping worker.

<!-- github-only -->

[<img src="docs/parcel-harbor.jpg" alt="Watch Stack to Source trace a checkout in Parcel Harbor on YouTube" width="640">](https://youtu.be/2LROQz5KriY)

[Chapters and captions](docs/walkthrough.md) · [Start and stop](#start-and-stop) · [Try the demo](#try-the-demo) · [Request journeys](#request-journeys) · [Map a repository](#map-a-repository) · [Open from GitHub](#open-from-github) · [AI providers](#ai-providers) · [Large repository engine](#large-repository-engine) · [Contributing](#contributing) · [License](#license)

<!-- /github-only -->

Parcel Harbor is the example built for the video. The bundled demo, **Orbit Store**, lets you try the same controls on a checkout that passes through Nginx.

![Orbit Store checkout from the web client through Nginx and the API to PostgreSQL](docs/overview.png)

## Start and stop

Use Git and Node.js 24 with npm. The project requires Node.js 22.18 or newer. The commands below work in a Linux shell, including Ubuntu on WSL 2. The npm commands are also available from PowerShell.

```sh
git clone https://github.com/maimedlord/stack-to-source.git
cd stack-to-source
npm ci --ignore-scripts
npm run build
npm start
```

Open [the local map](http://127.0.0.1:4173/) in a browser. Orbit Store opens with five services, 18 files, three automatically detected requests and three saved feature paths. It needs no cloud account, API key, database or running copy of the application you want to explore. Press **Ctrl+C** in the server terminal to stop it.

On Linux or WSL, you can also run `./start.sh` after cloning. It installs dependencies if the ZIP reader is missing, builds when needed and starts the viewer. Use `./start.sh --stop` to stop that instance from another terminal. If the default port is busy, use `./start.sh --port 4174` and `./start.sh --stop --port 4174`.

## Try the demo

1. Point at **API server → services → inventory.py** and scroll in. Keep the pointer over the file. The SQL that updates stock becomes readable inside `reserve_stock`.
2. Under **Connections here**, select `checkout` to see where it calls `reserve_stock`, or `products` to visit the table it updates. Click a connection to inspect the lines that explain it.
3. Press **F** to fit the whole map. Under **Request journeys**, open **POST /api/checkout**. Choose **Play journey** to follow the request to the selected destination or **Start journey** to step through it with **]** and **[**.
4. Open the project menu and select **Explore this app**. Search for `readBrowserFiles` to see how Stack to Source reads a folder.

## Request journeys

Open a request in the Explorer to see what the imported files can establish about its path. Each destination has its own sequence of steps. Select a step to zoom to its primary line. Each reference under that step opens the source reader at the cited line. **Show on map** returns to the same journey.

In Orbit Store, the **Place order** button calls `checkout`. The browser sends `POST /api/checkout`. The Nginx location forwards it to an upstream on port 8000. The systemd unit shows which Python application starts on that port. The application registers a router that handles the request.

Choose a destination to follow either operation reached from this handler.

| Destination | Function | SQL | Schema |
| --- | --- | --- | --- |
| Update stock | `reserve_stock` | `api/services/inventory.py:8` | `postgres/schema.sql:1` |
| Create the order | `create_order` | `api/services/orders.py:8` | `postgres/schema.sql:8` |

![The checkout journey focused on the stock update, with its database call and configuration references](docs/source.png)

- Click a file, function or table to find requests that touch it. For example, inspecting `orders` opens the order branch when you choose checkout.
- Use **Copy journey references** to copy the selected branch's steps and file locations. The list includes any gaps and possible matches for review. It omits source snippets. Check the names and paths before sharing.
- Expand **Partial journey** to see what evidence is missing or conflicting. Inspect candidate references or choose **Attach configuration** to add a missing proxy configuration, service file or SQL schema. The viewer analyzes the current snapshot with the extra files and reopens the request if it can still identify it.
- On a phone, open the Explorer to select a journey. Tap the compact step title to reopen the list, or the code icon to read the current line.

The analyzer builds these journeys from the files. Try opening `examples/marketplace` as a regular folder. It finds the requests without the demo layout or the hand-authored **Feature paths**.

### Play a journey or step through it

Choose a destination, then select **Play journey** to follow the selected branch to its last step. **Pause** holds the current view, even partway through a zoom or a connection highlight. **Resume** continues from there. At the last step, **Replay** starts again from the beginning.

For manual control, choose **Start journey**, use **[** and **]** or select any step. **Play journey** can continue from that step. Choosing another step or moving the map by hand ends playback. Opening the source reader or switching tabs pauses it. The same controls work in **Feature paths** with **Start path** and **Play path**.

### Adjust journey timing

The default is **0.8 seconds per zoom level** in both directions. One level doubles or halves magnification. Zooming out from 32× to 1× takes five levels, or 4 seconds. Zooming back in from 1× to 4× takes two levels, or 1.6 seconds. The camera also accounts for fractions of a level.

Open the **Settings** gear or choose **Zoom speed → Customize timings…**. Under **Journey timing**, adjust **Zoom out** and **Zoom in** independently. Larger values make the camera move more slowly. Choose a depth from one to eight levels each way and select **Play preview**. This example leaves your map in place. If you were playing a journey, choose **Done**, then **Resume**.

- **Hold per file** highlights each file among its neighbors for 0.4 seconds by default. A 0.5-second pan is split around a 0.6-second connection highlight. Short moves in the same file skip these holds. **Read code** gives you 2 seconds after arrival before playback advances. These times stay the same at every depth.
- Timing edits save automatically as **Custom** for this viewer address. If browser storage is unavailable, changes last only for the current tab. You can switch presets and return to **Custom**. Previously saved zoom times now apply per level. **Restore defaults** clears the saved custom timings and keeps your camera choice.
- The Explorer's **Zoom speed** menu also offers **Fast** (0.125 seconds per level), **Normal** (0.375), **Slow** (0.75) and **Presentation** (1.25). These presets skip file holds. **Instant** skips map animation. **Read time** adjusts the wait after arrival.
- If your browser requests reduced motion, the map jumps to each step even with a speed such as **Presentation** selected. Choose **Enable zooms** under the playback controls or in **Settings → Journey timing** to use your selected speed for journeys, feature paths and the preview. In the compact player, open the gauge menu. This choice saves for the viewer address in your browser. **Follow system** or **Restore defaults** returns to the browser's motion preference. Ordinary map controls always follow that preference.
- **Camera** defaults to **Straight**. For moves between files, the map zooms straight out, pans at a fixed scale, then zooms straight in. Choose **Curved** to start panning during the zoom. Camera changes apply to the next move.

On a phone or with the Explorer closed, use the play button and the gauge icon for playback and zoom speed. Tap the step title to reopen the full controls. On phones, this pauses playback while the list covers the map.

Try **Default** on `POST /api/checkout`. Select **HTTP request**, then press **]**. The map pulls back, highlights the HTTP connection from the web client to Nginx, then zooms in on `proxy_pass`. A dashed **Path order** line in a feature path shows a reading sequence where the map has no direct connection. Skipping steps does not create a new link.

### What the evidence means

A journey is a static explanation of a possible path. It cannot tell you which conditions were true during a particular request, whether a transaction committed or which deployment is running. The service startup command identifies the application. Traffic does not pass through systemd.

**Source complete** means the selected destination has a continuous chain of cited source lines. A browser journey can start at an event, a React effect or a data subscription. To reach a table, it must follow the frontend code into an HTTP request and handler, then show a database operation and its table or view declaration. Expand the summary above the steps to inspect individual stages. Select a stage to jump to its evidence.

**Deployment configured** means the viewer matched a proxy and service configuration to a handler. Even then, the files cannot establish that the service is running. **Deployment unverified** is independent of source completeness. For example, an app served directly by an application server can have a complete source journey without Nginx or a systemd unit. A conflicting proxy rule, an external destination or an ambiguous handler can still prevent a route match. A configured launcher or local fallback is evidence of a possible setup. No runtime agent, database connection or logging change is required.

### Read the counts

When the analyzer detects multiple origins, the selector lists the ones it found. It uses file locations and event evidence to classify requests as **Browser**, **Test**, **Background job** or **API client**. If there are browser requests, the Explorer starts with those. Choose **All origins** to include the rest. If multiple apps appear, select one from **All apps**. With more than six requests, you can also search by route, caller file, function or table. The Explorer remembers your filters while you follow a journey.

| Filter | What it counts |
| --- | --- |
| **To table** | A request with a known method, a traced database operation and a table or view. Every reported destination has evidence. |
| **Response** | A request traced to returned data, a computed result, file metadata or an in-memory update. No database step is required. |
| **Conditional** | The HTTP method depends on input. At least one method has a traced destination. Each alternative has a traced destination or an explicit absence of a matching handler in the analyzed source. |
| **Partial** | A request that still needs evidence. Examples include an unknown method, competing routes or a gap inside a matched handler. |

Each row represents a logical request at a call site. Multiple controls can use the same endpoint. A conditional URL can produce more than one row when both alternatives are known. A retry within the same helper and multiple SQL operations behind one request do not increase the request count. Choose a destination to inspect each operation independently. A complete branch can appear inside a request that also has an incomplete branch.

**Conditional methods** appear as a single request, such as `POST/GET /reports`. In a helper using `body ? "POST" : "GET"`, a JSON object selects POST and `null` selects GET. Choose a method to see its condition, references and destinations. If only POST has a handler, GET stays visibly unmatched and the request counts once under **Conditional**. The analyzer does not infer a runtime status code. If a method is unknown, neither route is found or a matched route needs more evidence, the request stays **Partial**.

**Computed response** appears under **Response**. Follow the calls to the returned value, then open the response step to inspect the supporting calculations. Long lists of references are grouped by file. The Python analyzer can follow function-local imports, cached helpers, generated collections, validation branches, dictionary merges and selected NumPy and SciPy operations. It checks source without running Python. Unresolved calls, unsupported effects, cycles and traversal limits leave the calculation open for review.

### What the analyzer follows

- **Browser** — DOM and JSX events, React effects, imported hooks, callback props and context actions. Request sources include shared `fetch` clients, supported generated SDK methods, TanStack Query subscriptions and mutations, SWR with literal keys, and inline scripts in HTML and Jinja templates.
- **Routing** — local and loopback paths, Next.js App Router handlers and static rewrites, Nginx locations and upstreams, and literal development proxies in `setupProxy.js`. The analyzer groups Compose services by project directory and name, retains the source of each service definition and uses build contexts to separate independent examples. A restart-only override preserves the base image.
- **Backend** — systemd and Uvicorn launchers, FastAPI factories, routers and dependencies, Flask blueprints and explicit HTTP method guards, Express registrations and relative CommonJS exports. Selected Spring controllers and Rust Actix Web and Hyper handlers are also supported. The analyzer can follow helpers, typed services, forwarded arguments and selected thread-pool callbacks.
- **Storage** — executed SQL calls and schema declarations, plus supported SQLAlchemy, Flask-SQLAlchemy, SQLModel, Drizzle and Spring Data JPA operations. ORM steps describe the operation or related records requested by the code. The SQL emitted at runtime may vary. A metadata query with no table stays partial.

When a supported CommonJS module selects an adapter using an environment variable, the destination picker shows both alternatives and their conditions. Inspect each branch to see its implementation and schema. An unresolved alternative keeps the request partial. A method guard can also rule out a write for one HTTP verb while leaving it visible for another. If a Python test directly asserts an HTTP error status for a request, a potential write stays open for review.

Static analysis can miss runtime URLs, conditional middleware, indirect callbacks, generated queries, complex ORM relationships and dynamically loaded code. The counts describe discovered requests and destinations. They do not measure the share of all possible runtime paths. Unknown steps stay open for review. In regular mode the Explorer shows up to 250 local requests. Database tracing checks shorter paths first and reports when it reaches a limit of 22 call levels, 1,200 visits, 3,600 queued paths or 96 destinations per request.

## Map a repository

### Choose files in the browser

Select **Open repository → Choose a folder** and choose a project or subtree. You can also drag a single project folder from your file manager onto **Choose a folder**. Opening a folder reads files locally in your tab without uploading them or executing their contents. Optional [AI requests](#ai-providers) require a separate review.

**Regular imports of large folders.** On browsers that support direct folder access, the picker asks for read access and skips directories such as `node_modules`, `.git`, `.next` and `venv` before listing their contents. Dropping a folder also skips these directories early. The viewer shows progress as it scans, reads and maps the project. Select **Cancel** or press **Escape** during import to keep your previous map.

If your browser blocks direct access, try dropping the folder or select **Use standard picker**. Browsers without direct folder access use the standard picker automatically. It can take a while to list every file before the viewer gets control. If the browser asks to *upload* thousands of files, cancel that prompt and try dropping the folder instead.

- Choose **Attach configuration** in the Explorer or **Open repository → Attach service files** to add files outside the repository, such as a systemd unit, an Nginx proxy configuration or PostgreSQL and Redis settings. Compose files inside the repository are recognized automatically.
- Select a folder and choose **Map as service** to give it a name, role and port. Use **Message queue** for a broker the map hasn't identified. Stack to Source recognizes common broker names such as RabbitMQ, Kafka and ActiveMQ in Compose services and top-level folders. Add a connection from the inspector if the analyzer missed one.
- Use **+** next to **Feature paths** to choose files, functions and services in the order you want to visit them. Name the path and select **Save path**. This lets you follow asynchronous work, such as a queue publisher and a worker, even when the analyzer cannot connect them.

Regular browser selections are snapshots. Reopen the folder to load changes or after refreshing the page. The project menu keeps recent selections in memory until you reload or close the tab. Handwritten labels, connections and feature paths are stored in this browser's local storage for the viewer address and project identity. These may include file paths and symbol names. Clearing site data removes the annotations. The viewer does not put source file contents into local storage.

### Start with a repository and external service files

From the checkout, after building, try this example in a Linux shell.

```sh
npm start -- --port 4174 --repo ./examples/marketplace/api \
  --config ./examples/marketplace/nginx/nginx.conf \
  --config ./examples/marketplace/postgres/postgresql.conf
```

Open [the map on port 4174](http://127.0.0.1:4174/). Replace the example paths with your own. Repeat `--config` as needed. Paths must be readable from the operating system running the viewer. In WSL, use Linux paths inside that distribution or select an accessible folder through your Windows browser. Reload the page to rescan files supplied at launch.

On Linux and WSL, a second viewer started with `--repo` from the same checkout appears under **Running locally** in **Switch project** and **Open repository**. Select its name to open the map in a new tab. This works even when the browser’s folder picker cannot reach the Linux path. The list uses this checkout’s live process records and shows only project names and loopback ports. If the server stops, start it again with its original arguments.

**Private code** — The viewer listens on `127.0.0.1`. The server takes file paths from its launch arguments. Other processes on your computer can read a project served this way while the viewer runs. Keep the port local and stop the viewer when you finish. The regular browser picker keeps selected files in the tab. The optional engine uses the loopback server.

## Open from GitHub

In the built local viewer, choose **Open repository → Open from GitHub**. Select **Try Stack to Source** to map the published version of this project. You can also paste a public `https://github.com/owner/repository` URL or enter `owner/repository` and select **Preview**.

1. **Find a project.** Under **Browse GitHub**, search by keyword, language, topic or minimum stars. Sort by stars, best match or recent updates. Search with the filters empty to see popular repositories. Select a result to preview it.
2. **Pick a revision.** The preview starts on the default branch. Choose **Change revision** for another branch, release tag or commit ID. You can also paste a branch, release or commit URL directly. The download uses the exact commit shown, even if the branch moves.
3. **Check space and choose a destination.** Review estimated ZIP and extracted sizes and the space available to the local viewer. Estimates can differ from the actual archive. The viewer needs temporary space for analysis even if you save the ZIP on another drive.
4. **Download and open.** Choose an analysis scope and whether to save the index. Follow download and extraction progress, then review the [large repository engine](#large-repository-engine) assessment before starting analysis. Use **View on GitHub** from the index, source reader or journey evidence to visit the pinned revision, file or line.
5. **Manage copies.** Return to **Open from GitHub → Downloads** to see storage use, reopen a snapshot offline or **Check for updates**. A branch checks its current tip, a release tag checks [GitHub’s designated latest release](https://docs.github.com/en/rest/releases/releases#get-the-latest-release) and a commit checks the default branch. Reviewing and saving another revision keeps both copies.

### Where downloads live

- **Local library** saves one ZIP per download in `~/Downloads/Stack to Source` on the computer running the server. In WSL this is inside the distribution. To set another library, start the viewer with `npm start -- --downloads "/path/to/library"`. Reopen the viewer with the same location to manage those files.
- **Folder on this computer → Browse…** lets supported browsers save the ZIP in a folder you choose, including a Windows folder when the viewer runs in WSL. Check the available space on that drive before saving. The browser can remember the folder in IndexedDB or ask you to select it again. When reopening or deleting the snapshot it sends the ZIP back to your local viewer for verification.
- **Temporary download** keeps no ZIP or saved index after the session. Use **End session** in the repository index to release the temporary files. Closing the tab also requests cleanup. The server expires abandoned sessions.

The server reads each [source archive](https://docs.github.com/en/repositories/working-with-files/using-files/downloading-source-code-archives) into a temporary local SQLite database under `~/.cache/stack-to-source/github/`. The database contains source bytes while open. Stack to Source skips symbolic links, does not fetch submodules and never runs the downloaded project. The archive limits are 2 GiB compressed, 8 GiB expanded and 500,000 entries. The viewer checks for 96 MiB of spare space on its own storage during the transfer and extraction.

Saved downloads have a local catalog entry and an optional separate index. **End session** before deleting an active download. **Delete download** asks for confirmation and removes that ZIP and its index. If the ZIP has changed, the viewer refuses to delete it. Use **Keep the ZIP and remove only the listing and index** to leave the file in place. Deleting a snapshot has no effect on GitHub.

**Privacy** — Public repositories only. Searches, revision lookups, archive downloads and update checks contact GitHub without signing in. Keep private information out of search terms and URLs. Indexing and static analysis run locally. A separate [AI request](#ai-providers) can send the evidence you approve to your selected provider. If you reach [GitHub’s public request limits](https://docs.github.com/en/rest/using-the-rest-api/rate-limits-for-the-rest-api), you can still reopen saved downloads.

## AI providers

**AI starts off.** Mapping, indexing and request journeys work without an AI account. The built local viewer can send a question and selected evidence to a model you choose. You pay any provider charges directly.

### Connect a model

1. Open **Settings → AI providers** and select **Enable AI**. The initial access setting for each repository is **Local only**. Use **AI off** to block AI for the current repository or uncheck **Enable AI** to turn it off for all projects in this browser.
2. Select a provider and a connection method. **Test connection** and **Discover models** query provider metadata without sending project contents. Both can use your key. Choose a chat model or enter its exact ID.
3. Select **Save and use**, then **Done**. Use **Add provider** for another model. Switch saved profiles from the dropdown in **Ask AI**.

| Provider | Where to connect |
| --- | --- |
| Ollama | Install a chat model yourself. **Find Ollama** checks `127.0.0.1` on ports 11434 and 11435 from this browser. You can also type the address. The viewer rechecks installed models before sending, excludes recognized cloud models and never requests a model download. |
| LM Studio | Start the local server and enter its base address, for example `http://127.0.0.1:1234`. |
| OpenAI, Claude or Gemini | Choose **Allow remote after review** for this repository first. Enter your own API key in the local settings dialog. Select a model that supports the relevant API and output limit. |
| OpenAI-compatible | Enter an API base URL such as `http://127.0.0.1:8080/v1`. The server should support Chat Completions. You can enter a model ID if it does not list models. |

**This browser · loopback** works without a key when the model runs on the browser's computer, including Windows with the viewer in WSL. The model server must allow the viewer's browser origin. **Viewer server · Node / WSL** connects from the local viewer process. Use it for a model in the same WSL distribution, for a trusted server on your network or for an authenticated API. Keys require a loopback connection through the viewer or HTTPS. A server can load a model into memory on the first question.

**Local only** permits loopback and explicitly entered private IPv4 endpoints. It blocks public AI endpoints and has no cloud fallback. A network model receives the approved data on another computer. Plain HTTP on a network is unencrypted. Only use servers you trust to process requests locally. The viewer cannot determine whether a third-party proxy or model server forwards data. Use loopback and an offline model for work that must stay on one machine. The separate GitHub browser still contacts GitHub when you use it.

### Ask the map

1. In Orbit Store, open **POST /api/checkout** and choose **Ask AI → Create a guided walkthrough**. You can also right-click a service, connection, file or visible line. Ask a question, explain a dependency, assess the impact of a change or draft documentation.
2. Choose **Review request**. Check the endpoint, question, references and **Exact request body**. Uncheck references you want to omit. You control whether to include short source excerpts, analyzer gaps and the preceding question and answer. The model gets a selection of up to 16 references. It cannot search for more files on its own.
3. Select **Send** when ready. The walkthrough prompt selects **Start tour when the answer arrives** by default. Use **Play tour**, pause, step, or open a citation in the source reader. The map follows your journey timing settings. A dashed **Path order** line indicates reading order. **End tour** returns to the answer and follow-ups.
4. For a partial journey, select **Investigate gaps with AI**. **Verified** lists static source locations. **AI inferred** labels the model's explanation. **Unresolved** retains analyzer gaps and additional questions. A citation can move the camera only to a reviewed location. Check the cited lines yourself. AI never changes the analyzer's results, journey counts or repository files.

### Privacy, keys and spending

- Opening a project never sends a model request. The viewer skips recognized sensitive paths and redacts common credentials from prompts and excerpts. Detection is incomplete. Inspect all fields, including identifiers and previous answers, before approving a request. The provider's data policies apply to what it receives.
- Repository access is a local preference. A regular browser import uses the project name and a fingerprint of its relative paths. Copies with the same layout can share a setting and file list changes can reset it. A private folder selected in the large engine uses the current folder handle. A saved index, a viewer launched with `--repo`, or a GitHub download uses its repository identity. Review the destination every time.
- Provider settings, access preferences and optional encrypted keys use browser storage for this viewer address. Unlocked keys live in the local viewer's memory for up to eight idle hours. **Save an encrypted key on this computer** requires a passphrase of at least 12 characters. Keep the passphrase separately. Reloading requires unlocking again. Use **Lock key** to end access or **Forget key** to remove the saved copy.
- The conversation is held in memory for the open project. **Clear AI conversation** clears it. Switching projects or reloading also clears it. A provider may keep its own records. Model replies are text and references only. They cannot execute commands, write files or install plugins.
- Under **Usage and spending limits**, set maximum output tokens and, optionally, enter input and output prices in USD per million tokens and a monthly limit. The viewer reserves estimated usage before each request and reconciles it with reported counts. Missing usage details and interrupted requests can leave conservative estimates. A limit requires both prices and no unpriced usage earlier in that profile's UTC month.
- Usage totals are stored per profile and month in `~/.cache/stack-to-source/ai-usage.sqlite` on the viewer machine. No prompts, responses or keys go into that database. Limits apply only to that profile in this viewer. Provider billing, reasoning tokens, model pricing, caching and other applications can affect actual charges. Use provider-side controls too.
- **Provider plugin and actions** imports and exports version 1 JSON presets with an adapter, endpoint, model and up to six prompts. Check addresses and instructions before connecting. Exports omit keys, conversations, rates and project preferences. Custom names, URLs and prompts can still be private.

<!-- github-only -->
See the [provider development guide](docs/ai-providers.md) and [example local review plugin](docs/architecture-review.ai.json).
<!-- /github-only -->

## Large repository engine

The regular viewer remains the default. For a large folder, select **Open repository → Large repository engine** in the built local viewer. Choose a scope, select **Choose folder** and grant read access. This option requires a browser with a direct directory picker. It sends the inventory, in-scope content and pages you request to the Stack to Source server on this computer. The regular browser picker keeps the selected files in the tab.

You can also point the server directly at a folder it can read. This avoids browser directory enumeration and works without a browser folder picker. Try the bundled example after building the app.

```sh
npm start -- --large --repo ./examples/marketplace --port 4175
```

Open [the engine on port 4175](http://127.0.0.1:4175/). On Linux or WSL, the equivalent launcher is `./start.sh --large --repo ./examples/marketplace --port 4175`. Use a path visible inside the running distribution. External `--config` attachments are available in regular mode. The engine reads only the selected root.

### Choose how much to analyze

The engine inventories the accessible folder tree in every scope. **Files** lists entries outside the current analysis scope too. Paths are classified by name, so check the inventory for unusual project layouts.

| Scope | What is included |
| --- | --- |
| Application (default) | First-party source and configuration |
| Extended | Application plus tests, documentation and examples |
| Dependencies | Extended plus installed libraries and vendored code |
| Complete | All accessible regular files, including generated files and build outputs, subject to the safeguards below |

Right-click an entry under **Files** or use its **•••** menu. **Include in analysis** adds a file or folder to the scope. **Remove inclusion** reverses the override. Each change refreshes the index. You can also read individual excluded text files without adding them to analysis.

Common sensitive paths such as `.env` files, key files, secret names and `.git` contents stay out of automatic analysis, even in Complete. To read a protected file, open it in **Files** and choose **Reveal this file**. Recognized binaries, symlinks reported by the filesystem and special files have metadata only. Inaccessible entries and files that change during a read may need a refresh. Hidden files can contain sensitive information. Filename checks cannot detect every credential in source or configuration.

### Review the indexing plan

**Finding files** shows the folders being scanned, file and folder counts, the discovery rate and time spent working. The number of files is unknown during this walk. The animation follows the device's reduced-motion preference. You can pause or cancel. The engine reads metadata during discovery and uses that same inventory for analysis.

**Repository assessment** opens before source analysis by default. Check the file counts, size in scope, largest supported file and available resources. The browser skips size checks for excluded files, so **Known size** covers only the files measured. The table reports memory and CPU capacity visible to the engine and free space for the index and temporary files. In WSL these are the Linux environment's figures. Windows can have different limits.

If a selected local model shares this computer's memory, **Local AI** shows the extra memory allowed for the model. Automatic sizing uses its reported file size plus 20% and 512 MiB of overhead. Recent Ollama load statistics show RAM and GPU memory separately. The viewer avoids counting loaded memory twice for one minute after discovery, then uses the loading estimate again. Context length and GPU offload affect actual use. Estimates reduce the room used for index recommendations. Unknown memory or insufficient headroom brings back the approval screen.

Refresh model data with **Discover models** and **Save and use**. Under **AI providers**, set **Additional memory (MiB)** to override the estimate or clear **This model shares the viewer computer’s memory** for a different machine. Changes apply on the next index assessment. Existing indexing sessions keep their budgets.

- **Lightweight** leaves more capacity for other applications. **Balanced** is the usual recommendation. **Performance** can use a larger memory budget and more workers when the machine has room.
- Choose **Start with recommended settings** to accept the plan. Select another preset or expand **Advanced settings** for a custom memory budget and worker count. The disk estimate includes room for temporary work and takes previous index size and reuse into account. Actual requirements vary with the code.
- **Always ask before indexing** applies when opening a repository. **Use recommended settings automatically** skips the review when the plan fits. Missing measurements or resource pressure bring the review back. Refreshes within an approved session keep its settings.
- **Remember settings for this repository** saves the selected memory budget and worker count in this browser. They take precedence over automatic suggestions. The browser matches a picked folder by its handle, even when two folders have the same name. Remembering a budget stores a handle in IndexedDB independently of saving an index. Choose the scope and whether to save the index each time.
- Use **Restore defaults** and confirm the plan or apply the settings to return to manual review and forget the current repository's budget. To remove a saved index, use its separate clear action.

### Explore while indexing

- Follow indexing, linking, journey discovery and map preparation. Percentages describe the current stage when its total is known. **Minimize** lets you explore provisional results. Select the progress indicator under the toolbar to return. **Pause** and **Resume** take effect between batches. **Cancel** ends the session. An existing saved index may need a refresh after cancellation.
- Once ready, open the status button for coverage, resource adjustments, estimated and actual index size, and **Refresh index**.
- **Files** searches the whole index. Select **Paths**, **Symbols** or **References** to look for names, imports, exports, calls, routes and table references. Open a result to read it. **Map** shows the folder or nearby connections for a file.
- **Services** lists detected services and technology signals. Double-click a folder on the map to open it. The house and back buttons in the index bar return to the root or previous view. Use **More** for wide folders. **View source references** under a grouped connection opens individual links.
- **Journeys** lists requests across the index. Choose one to load its evidence, then use the ordinary steps or **Play journey**. The engine fetches visible source and preloads nearby steps into a bounded browser cache. The browser-to-database count requires static evidence for every required step of a browser request. Test requests and other clients are counted separately.
- The map loads up to 120 direct entries at a time plus a bounded preview of small subfolders. A focused file view shows up to 80 related files. A map also limits symbols and connections for rendering. Use the index for items beyond the current view. Manual labels, connections and feature paths in engine mode last only for that map view.

### Resources and storage

**Engine settings** accepts 256–8,192 MiB and one to eight workers, allowing at least 128 MiB per worker. The planner uses the file sizes, work in scope and available capacity to recommend a working target. This guides SQLite cache size, analysis groups and worker heaps. The server can use more RAM than the target. Reported server RAM includes its workers and other sessions. Browser memory is separate.

When available memory or disk space runs low, the engine limits concurrent workers and reduces batch sizes. Critical pressure pauses new work at a batch boundary. After capacity recovers, the engine restores the approved limits. A manual pause stays in effect until you resume. Large individual files and work already in progress can still affect the machine.

With a 1,024 MiB budget, supported files receive full-file analysis up to 1 MiB. The threshold scales from 256 KiB to 4 MiB with the budget. With streaming enabled, larger text files are scanned in 128 KiB blocks for line positions and opened in pages of up to 256 KiB. Use **Previous page**, **Next page** or enter a line number. Search and copy apply to the current page. Oversized files have no full syntax tree or journey analysis. Unknown text formats can be browsed without language-specific analysis.

The engine uses a local SQLite index and isolated parsing workers. Refresh checks the inventory and file versions, reuses unchanged file facts and recomputes affected groups of related files. A changed group can require reading its unchanged neighbors again. **Refresh automatically** checks 30 seconds after a scan finishes. **Find journeys in the background** is on by default. If you turn it off, use **Journeys → Find journeys now** when ready.

For very large systems the engine analyzes bounded groups of application and test files with supporting imports, services, routes and schemas. It indexes symbols, references and resolvable imports within dependencies and generated files separately. Journeys can miss connections across groups. Each group is limited to 1,500 requests and a bounded amount of evidence. Index coverage is distinct from language support or proof of live behavior.

**Private sessions** use a temporary index. **End session** closes it. Closing the tab also requests cleanup and the server expires abandoned sessions. **Save index on this computer** opts into reuse at `~/.cache/stack-to-source/`. The browser picker also stores a folder handle in IndexedDB to identify the same location after you select it again. Saved metadata includes paths, file versions, symbols, labels, relationships and journey evidence. It can be sensitive even though the index omits source file bodies. Use **Engine settings → Clear saved index** while that saved index is open to remove it and restart privately. Switching to private mode alone leaves an existing saved index intact.

For command-line setup, combine `--large --repo PATH` with `--scope application|extended|dependencies|complete`, `--memory 1024`, `--workers 2`, `--persist`, `--watch`, `--no-stream` or `--no-journeys`. Explicit command-line memory or worker settings preselect a custom budget and take precedence over remembered values. Applying settings from an open index restarts the session with the chosen limits.

## Navigation

| Action | Control |
| --- | --- |
| Zoom around the pointer | Scroll or pinch |
| Pan | Drag or use the arrow keys |
| Inspect a component, line or connection | Click |
| Focus a component | Double-click |
| Search services, routes, files and symbols | **Ctrl+K**, **⌘K** or **/** |
| Zoom in or out | **+** or **−** |
| Fit the system | **F** or **0** |
| Revisit a view | **Alt+←** or **Alt+→** |
| Step through a request journey or feature | **[** or **]** |
| Clear a selection or close a panel | **Esc** |

The Explorer and breadcrumbs track your position. The minimap shows the area in view. Change connection visibility from the **Connections** menu.

Press **?** for Help and shortcuts, or tap the question mark in the bottom bar on a phone. Help links to the Parcel Harbor video. In the production build, choose **Open the illustrated guide** to read the [local guide](http://127.0.0.1:4173/guide) in a new tab.

## Themes and colors

Open **Settings → Appearance**. **Original** keeps the familiar dark map and is the default. Choose **Midnight**, **Daylight**, **Dusk** or **High contrast** to change the map, Explorer, minimap, source reader and controls together. Switch between **HTTP** and **SQL** in the live preview to see which files, connection and source line stand out.

- Click a swatch or enter a six-digit hex color. You can change colors for web clients, API servers, databases, caches, gateways, message queues, workers, configuration and general services. **Active connection**, **Selected file** and **Source highlight** are independent. A dashed outline and a message flag low contrast or similar colors.
- Each preset remembers your edits automatically in this browser at this viewer address. If storage is unavailable, edits last until you reload or close the tab. **Reset colors** restores the current preset. **Restore defaults** clears all appearance edits and returns to **Original**. Neither affects journey timing.
- **Export theme** downloads a JSON file containing the active preset and its colors. It contains no project names, paths, code or timing settings. Use **Import theme** to apply it in another browser. Importing replaces the colors for that preset. Choose **Undo** immediately to recover the previous settings. Files must be Stack to Source themes of 16 KiB or less. If a file fails validation, your current colors stay in place.

## How to read the map

The directory tree supplies the hierarchy. In regular mode, a browser worker parses source and configuration files to infer services and relationships. Connections are grouped at a distance. Select a line or its label to inspect supporting references.

- Python and JavaScript/TypeScript have the most detailed support for declarations, imports and calls. Go, Java and Rust also have syntax-aware navigation. Lighter checks recognize selected declarations and references in Ruby, PHP, Dart, C/C++ and Terraform. A navigation link alone does not establish a browser journey.
- Feature paths give a reading order. Stack to Source does not trace live requests. Generated routes, runtime configuration, ambiguous names and dynamic calls can lead to missing or incorrect links. Check the evidence before depending on a connection.
- A regular map can include up to **3,500 supported files**, **512 KiB per file** and **24 MiB combined**. The CLI and folder picker use the same directory order and count accepted files toward the limits. Incomplete import warnings show how many paths were skipped for each reason and the first omitted path. Open a smaller subtree to inspect omitted code.
- The regular importer skips hidden entries, common dependency and build directories, binary files and common secret filenames. Credentials embedded in readable source or configuration can still appear. Check what is visible before sharing your screen or screenshots.

## Development

After installing dependencies, run `npm run dev` for the Vite server at [127.0.0.1 on port 5175](http://127.0.0.1:5175/). This mode supports the built-in projects and browser picker. Use the production server for AI providers, GitHub browsing and downloads, the optional engine, `--repo`, `--config`, the local guide and third-party notices.

```sh
npm test
npm run build
npx playwright install chromium
npm run verify
```

`npm run verify` runs the analysis and layout tests, type checks, production build, engine tests and Chromium browser tests. After building, `npm run test:engine` runs the engine and server-side integration tests. For a synthetic scale test, run `npm run benchmark:engine -- 1000000 complete`. It generates small, repeated TypeScript inputs in memory with 1% application files and 99% installed packages. It checks inventory, analysis, refresh and paging. Real projects can take much longer. The browser tests use loopback ports 47173–47178. AI and GitHub tests use local fixtures and temporary storage. They require no provider accounts or keys. On a fresh Linux installation, Chromium may require additional system libraries.

| Area | Source |
| --- | --- |
| File selection and worker coordination | `src/workspace.ts` |
| GitHub search, previews, download management and source links | `github/` and `src/github/` |
| AI settings, adapters, evidence, map guidance and metering | `src/ai/`, `ai/` and `public/ai-loopback.js` |
| Optional local index, streaming and analysis workers | `engine/` and `scripts/engine.mjs` |
| Large repository controls, page cache and map views | `src/engine/` |
| Language parsing, service detection and links | `src/analysis/` |
| Map geometry, zoom and drawing | `src/model.ts` and `src/map/` |
| Explorer, inspector and source reader | `src/main.tsx` and `src/ui/` |
| Local server, file scanning and launcher | `server.mjs` and `start.sh` |
| Example code and guided paths | `examples/marketplace/` and `src/sample.ts` |
| Automated checks | `tests/` |

When reporting a problem, use a small reproducible example with invented data. Remove private paths, source code, tokens and credentials from screenshots and reports.

## Contributing

You can report a bug or suggest a feature without signing anything. To contribute code, tests, documentation or artwork, see [how to contribute](https://github.com/maimedlord/stack-to-source/blob/main/CONTRIBUTING.md) and read the [Contributor License Agreement](https://github.com/maimedlord/stack-to-source/blob/main/CLA.md).

Contributors keep ownership and grant Alex Haas permission to commercialize and relicense their contributions, including in paid or closed-source editions, without royalties. Each contributor signs once per agreement. The pull request check verifies the signature and its public receipt. Employer or client rights require separate written authorization. The public license remains version 1.1.

## About the creator

Stack to Source was created by Alex Haas. I'm interested in helping organizations understand, simplify and improve complex software systems.

For professional inquiries, contact [mralexhaas@gmail.com](mailto:mralexhaas@gmail.com).

## License

Stack to Source is **source-available** under the [Stack to Source License 1.1](LICENSE). You can use it at work, modify it and share it for free with attribution.

You can charge a client to trace, explain or improve the client's own code. This license prohibits charging for Stack to Source or its forks, including paid hosting, installation, customization, maintenance, support and training. The restriction also covers bundled fees, advertising revenue, sponsorships, donations and tips tied to the app or those services.

Alex Haas retains the option to offer separate commercial terms for rights he controls. Version 1.1 does not change permissions already granted under earlier terms.

Keep the copyright and attribution notices intact. Include the license and the following credit with each distributed copy. Make both accessible in the interface when sharing or hosting the app. Identify modified versions as modified.

Stack to Source by maimedlord and contributors<br>
<https://github.com/maimedlord/stack-to-source>

Third-party libraries, fonts and icons retain their own licenses. The build generates [third-party notices](http://127.0.0.1:4173/third-party-notices.txt) in `dist/third-party-notices.txt`.
