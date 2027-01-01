# From checkout to shipment

**[Watch the Parcel Harbor walkthrough on YouTube (6:57)](https://youtu.be/2LROQz5KriY)** · [English captions (SRT)](walkthrough.en.srt) · [Try it in Orbit Store](#try-the-highlighted-connections)

Where does an order go after a customer clicks **Place order**? In Parcel Harbor, a Next.js storefront sends a request to FastAPI. Checkout writes the order and an outbox entry to PostgreSQL. A separate process reads the outbox and publishes the order ID to RabbitMQ for a shipping worker.

The video uses two ways to explore that code.

- Under **Request journeys**, the analyzer finds four destinations for `POST /api/orders`. Select **INSERT INTO orders** to see 10 steps backed by 25 source references. **Source complete** means the references reach the table definition. **Deployment unverified** means the files do not establish the live setup.
- Under **Feature paths**, you choose the reading order. The seven stops in **Order fulfillment** were saved by hand. A dashed **Path order** line marks that choice. Matching `orders.placed` in the publisher and consumer is a clue you can inspect. The map cannot confirm that a message crossed the broker.

## Follow along

| Time | What to look for |
| --- | --- |
| [00:00](https://youtu.be/2LROQz5KriY) | Follow one order from the checkout button to the warehouse. |
| [00:15](https://youtu.be/2LROQz5KriY?t=15) | Select the project root in **Open repository → Choose a folder** to see Parcel Harbor's five services on one map. |
| [00:37](https://youtu.be/2LROQz5KriY?t=37) | Choose the order write from the stock, order, order item and outbox destinations. Check the evidence summary. |
| [01:02](https://youtu.be/2LROQz5KriY?t=62) | Open **Settings → Journey timing**. Compare one level with five and select **Play preview**. |
| [01:38](https://youtu.be/2LROQz5KriY?t=98) | Set different rates for zooming out and in. Restore the defaults, adjust the pauses and reopen Settings to check the saved values. |
| [02:10](https://youtu.be/2LROQz5KriY?t=130) | Use **Start journey** for manual steps or **Play journey** for autoplay. The button calls `submitOrder`. |
| [02:26](https://youtu.be/2LROQz5KriY?t=146) | Pause and open the request reference. The `fetch` call starts at line 14 of the checkout page. |
| [02:41](https://youtu.be/2LROQz5KriY?t=161) | Resume and follow the Next.js rewrite from `/api/orders` to `/v1/orders`. |
| [03:05](https://youtu.be/2LROQz5KriY?t=185) | Match port 8000 to the service command, then follow the FastAPI router into `checkout`. |
| [03:33](https://youtu.be/2LROQz5KriY?t=213) | Compare the short move to `insert_order` with the longer move across services to PostgreSQL. |
| [03:59](https://youtu.be/2LROQz5KriY?t=239) | Match the ID in the insert to the primary key of `orders`. **Replay** starts the journey again. |
| [04:23](https://youtu.be/2LROQz5KriY?t=263) | Switch to **INSERT INTO outbox**. Use **Previous step** to go from the table back to the write. |
| [04:54](https://youtu.be/2LROQz5KriY?t=294) | Return to the Explorer, open **Order fulfillment** under **Feature paths**, review the stops and play the path. |
| [05:18](https://youtu.be/2LROQz5KriY?t=318) | Follow `dispatch_one` to `publish_order`. The relay picks an unpublished row and sends its order ID. |
| [05:43](https://youtu.be/2LROQz5KriY?t=343) | Inspect **Path order** and compare the RabbitMQ routing key with the queue name in `consume`. |
| [06:07](https://youtu.be/2LROQz5KriY?t=367) | Check when the worker acknowledges the message. `ON CONFLICT (order_id) DO NOTHING` guards against a second shipment for the same order. |
| [06:30](https://youtu.be/2LROQz5KriY?t=390) | See how `shipments.order_id` serves as the shipment's primary key and references `orders.id`. |
| [06:44](https://youtu.be/2LROQz5KriY?t=404) | Pick a button and destination in your own project. |

## Match the timing in the video

One zoom level doubles or halves magnification. At the default **0.8 seconds per level**, a five-level preview takes four seconds to zoom out and four to zoom in. The pan, highlights and reading time are separate. At [01:38](https://youtu.be/2LROQz5KriY?t=98) the preview briefly uses 1 second out and 0.6 seconds in per level. The tour then uses the default zoom rates with longer pauses.

| Journey timing | Default | Tour |
| --- | ---: | ---: |
| Zoom out | 0.8 s/level | 0.8 s/level |
| Zoom in | 0.8 s/level | 0.8 s/level |
| Hold per file | 0.4 s | 0.8 s |
| Connection | 0.6 s | 1.5 s |
| Pan across | 0.5 s | 0.5 s |
| Read code | 2 s | 3 s |

Select **Straight** under **Camera** to keep the file centered during each zoom. Changes in **Settings → Journey timing** save as **Custom** in this browser. **Restore defaults** clears the custom timings and leaves the camera choice in place. If your system requests reduced motion, the map moves instantly. [More about playback and timing](../README.md#adjust-journey-timing)

## Try the highlighted connections

Parcel Harbor was created for the recording. [Start Stack to Source](../README.md#start-and-stop) to try the controls with [Orbit Store](../examples/marketplace/), the built-in example. Its checkout uses Nginx and has two database destinations.

1. Under **Request journeys**, select **POST /api/checkout**. Leave the destination on **UPDATE products**. Choose **Play journey**, or **Start journey** and **]** to advance manually.
2. Follow the [Place order button](../examples/marketplace/web/pages/Cart.tsx#L18) to the [browser request](../examples/marketplace/web/pages/Cart.tsx#L8-L12). Watch the HTTP connection light up on the way to [the Nginx forwarding rule](../examples/marketplace/nginx/nginx.conf#L11-L12). Choose **Pause** to hold the view during autoplay.

   ![Orbit Store at step three with the HTTP connection from the web client to Nginx highlighted](checkout-http.png)

3. Match [port 8000](../examples/marketplace/nginx/nginx.conf#L3-L5) to the [startup command](../examples/marketplace/api/orbit.service#L7). Follow the [router registration](../examples/marketplace/api/main.py#L5) to the [checkout handler](../examples/marketplace/api/routes/checkout.py#L19-L25).
4. Select **SQL statement** to inspect the [stock update](../examples/marketplace/api/services/inventory.py#L8-L10). Press **]** to follow it to the [products table](../examples/marketplace/postgres/schema.sql#L1-L6).
5. Switch to **INSERT INTO orders** at the last step. Press **[** to work backwards from the [orders table](../examples/marketplace/postgres/schema.sql#L8-L12) to the [insert](../examples/marketplace/api/services/orders.py#L8). **Copy journey references** gives you the selected branch's file paths and line numbers.

To compare the detected journey with a hand-picked sequence, choose **Back to explorer → Feature paths → Checkout**. This saved path visits both writes in a single tour. [How to interpret the evidence](../README.md#what-the-evidence-means)

## Using Stack to Source at work

You can use Stack to Source to trace and explain a client's checkout flow for a fee. The [Stack to Source License 1.1](../LICENSE) prohibits charging for the viewer, its forks or services such as training people to use the viewer. See the [license summary and attribution requirements](../README.md#license).
