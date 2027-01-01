# From the browser to the database

Where does the stock count change when a customer clicks **Place order**? Follow the checkout request in Orbit Store, the demo that opens when you [start Stack to Source](../README.md#start-and-stop).

**[Watch on YouTube (4:40)](https://youtu.be/R45szPvSXZM)** · [English captions (SRT)](walkthrough.en.srt) · [Example project](../examples/marketplace/)

## Try the highlighted connections

1. In **Request journeys**, select `POST /api/checkout`. Leave the destination on **UPDATE products**.
2. Set **Zoom speed** to **Slow** and click **Start journey**. Press **]** once to move from the button to the browser request.
3. Switch to **Presentation** and press **]** again. Watch the map pull back, highlight **Web client → Nginx**, then zoom in on [the forwarding rule](../examples/marketplace/nginx/nginx.conf#L12). The video shows this connection at [00:55](https://youtu.be/R45szPvSXZM?t=55).
4. Select **SQL statement** (step 8) and press **]**. At [02:20](https://youtu.be/R45szPvSXZM?t=140), the map highlights the connection between the API and PostgreSQL before zooming in on the [products table](../examples/marketplace/postgres/schema.sql#L1-L6).

![The HTTP connection from the web client to Nginx highlighted in the recorded walkthrough](checkout-http.png)

The video shows an earlier version with fixed travel times. The current app allows **0.8 seconds per level** by default. Each level doubles or halves magnification. Deeper moves take longer, so the timing may differ from the recording. Open [**Settings → Journey timing**](../README.md#adjust-journey-timing) to preview a move and adjust each direction separately. If your system requests reduced motion, the map goes straight to each destination.

## Follow along

| Time | What to look for |
| --- | --- |
| [00:00](https://youtu.be/R45szPvSXZM) | Select checkout. The [Place order button](../examples/marketplace/web/pages/Cart.tsx#L18) calls the checkout function. |
| [00:14](https://youtu.be/R45szPvSXZM?t=14) | Choose **Slow** and start the nine-step journey. |
| [00:32](https://youtu.be/R45szPvSXZM?t=32) | Find the [POST request](../examples/marketplace/web/pages/Cart.tsx#L8-L9) in the browser code and switch to **Presentation**. |
| [00:50](https://youtu.be/R45szPvSXZM?t=50) | Follow the HTTP link to Nginx. Click **Upstream address** to see [where it sends the request](../examples/marketplace/nginx/nginx.conf#L3-L5). |
| [01:09](https://youtu.be/R45szPvSXZM?t=69) | Match port 8000 to the [Python startup command](../examples/marketplace/api/orbit.service#L7). The service file identifies the application listening on that port. |
| [01:28](https://youtu.be/R45szPvSXZM?t=88) | Follow the [router registration](../examples/marketplace/api/main.py#L5) to the [checkout handler](../examples/marketplace/api/routes/checkout.py#L19-L20). |
| [01:46](https://youtu.be/R45szPvSXZM?t=106) | Follow the [call for each cart item](../examples/marketplace/api/routes/checkout.py#L22-L24) into [`reserve_stock`](../examples/marketplace/api/services/inventory.py#L1). |
| [02:00](https://youtu.be/R45szPvSXZM?t=120) | Open **Database call**. The [stock update](../examples/marketplace/api/services/inventory.py#L8-L10) subtracts the requested quantity only when enough stock remains. |
| [02:14](https://youtu.be/R45szPvSXZM?t=134) | Follow the SQL connection to PostgreSQL. The [stock constraint](../examples/marketplace/postgres/schema.sql#L5) prevents negative values. |
| [02:30](https://youtu.be/R45szPvSXZM?t=150) | Choose **INSERT INTO orders**, switch back to **Slow**, and press **[** to step from the [orders table](../examples/marketplace/postgres/schema.sql#L8) back to the [insert statement](../examples/marketplace/api/services/orders.py#L8). |
| [02:53](https://youtu.be/R45szPvSXZM?t=173) | Click **Copy journey references** to keep the files and line numbers for this branch. |
| [03:04](https://youtu.be/R45szPvSXZM?t=184) | Point at `inventory.py`, scroll to zoom, and drag to center the update. |
| [03:24](https://youtu.be/R45szPvSXZM?t=204) | Click **SQL** on the map and inspect the references behind the connection. |
| [03:44](https://youtu.be/R45szPvSXZM?t=224) | Search for `create_order` with **Ctrl+K**. Open **Source**, then search the file for `INSERT INTO`. |
| [04:06](https://youtu.be/R45szPvSXZM?t=246) | Open [the marketplace folder](../examples/marketplace/) as a repository. The video also demonstrates attaching a separate service file. |
| [04:30](https://youtu.be/R45szPvSXZM?t=270) | Try the route yourself. Use **[** and **]** to step through it and **F** to fit the map. |

The map infers a possible path from source and configuration files. It cannot confirm that a particular checkout ran or that its database transaction committed. [How to interpret the evidence](../README.md#what-the-evidence-means).
