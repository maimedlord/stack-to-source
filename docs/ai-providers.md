# Extending Stack to Source AI

For connection instructions and privacy settings, see [AI providers in the user guide](../README.md#ai-providers). AI is optional. The static analyzer, camera, source reader and index work without a model server.

## Share a preset

Use a version 1 JSON file to configure an endpoint that speaks one of the supported protocols. No rebuild is needed. For an example, save [the local review preset](architecture-review.ai.json) and choose **Settings → AI providers → Provider plugin and actions → Import plugin**. Inspect the URL and actions. Choose **Discover models** or type a model ID, then choose **Save and use**.

```json
{
  "version": 1,
  "adapter": "compatible",
  "name": "Team guide",
  "baseURL": "http://127.0.0.1:8080/v1",
  "model": "",
  "actions": [
    {
      "label": "Trace dependencies",
      "instruction": "Explain the selected dependencies and cite the evidence for each handoff."
    }
  ]
}
```

| Field | Rule |
| --- | --- |
| `version` | Must be the number `1`. |
| `adapter` | Use `ollama`, `lmstudio`, `compatible`, `openai`, `claude` or `gemini`. |
| `name` | Optional display name of up to 64 characters. |
| `baseURL` | Optional base address. The three built-in cloud APIs have fixed addresses. Omit credentials, query strings, fragments and trailing operation names. |
| `model` | Optional model ID, up to 200 characters. Leave it empty for local discovery after import. |
| `actions` | Up to six entries with a `label` of 1–55 characters and an `instruction` of 1–900 characters. An action fills the editable question. |

The file limit is 16 KiB. The importer rejects unknown fields, scripts and key fields. It cannot detect private information typed into a custom label, path or prompt. Inspect the file before sharing it. An import opens an unsaved profile and performs no discovery or generation. The user chooses the connection method, privacy, memory, authentication and pricing settings locally. A preset never changes these settings for an existing profile.

## Add a protocol adapter

The browser and the local Node gateway share the pure `Adapter` contract and registry in [providers.ts](../src/ai/providers.ts). For a new wire protocol, add a trusted source implementation to that registry and rebuild the viewer. The settings menu and preset validator use the same registry. Keep executable code out of user presets.

1. Give the adapter a label and default base URL. Mark fixed cloud services with `cloud: true`. A credential belongs in `headers(key)`. Never place secrets in paths, bodies, error strings or model names.
2. Implement `models(read)` to discover metadata using the provided transport. Return valid model names and any measured size, RAM and VRAM in bytes. Use an observation timestamp in milliseconds for live usage. Discovery should never generate text or pull weights.
3. Implement deterministic `chat(profile, chat)`. Return a relative API path starting with `/` and the JSON body, including the output limit. Serialize the instructions and untrusted evidence separately. This function drives the request review, usage reserve and outbound request. Never add tools, hidden context or an unreviewed second call.
4. Normalize `answer(raw)` to text, optional input and output counts and a truncation flag. Exclude hidden reasoning and tool requests. Leave unknown counts undefined so conservative accounting applies.
5. Cover discovery, generation, cancellation, local-only rules, errors and normalized usage with fixtures. Run `npm run verify`. Test with the bundled example before using a real project.

Current protocols use [Ollama chat](https://docs.ollama.com/api/chat), [LM Studio compatibility](https://lmstudio.ai/docs/developer/openai-compat), [OpenAI Responses](https://developers.openai.com/api/docs/quickstart), [Claude Messages](https://platform.claude.com/docs/en/api/messages/create), [Gemini generateContent](https://ai.google.dev/api/generate-content) and compatible Chat Completions endpoints.

## Preserve the trust boundaries

- [Evidence selection](../src/ai/evidence.ts) resolves existing map locations or asks the index for a bounded page. [Privacy filters](../src/ai/privacy.ts) remove recognized sensitive files and redact common credential patterns. The preview is the final opportunity to remove sensitive content. Model input includes only reviewed evidence, the question and any explicitly included prior context.
- The model returns a summary, ordered steps such as `{"id":"S2","note":"The handler looks up the order."}` and unresolved questions. Only matched evidence IDs can select a location. The viewer ignores model-provided paths, commands, URLs and line numbers as navigation instructions. Plain text still displays when a model omits structured steps.
- [The gateway](../ai/gateway.mjs) checks policy and ties the key to the profile and endpoint. [Server transport](../ai/transport.mjs) blocks redirects, limits response size and pins public DNS resolution. The [browser worker](../public/ai-loopback.js) only handles unauthenticated requests to HTTP loopback. Both routes require review before generation. Avoid logging raw input, replies, authorization headers, handles or passphrases.
- [Usage accounting](../ai/meter.mjs) reserves a conservative amount before sending. A browser-routed request reports token totals to the viewer, without sending the model's response to the gateway. The usage database contains profile IDs and monthly aggregates. The estimates are local spending controls and cannot enforce an account-wide billing cap.
- [Memory planning](../src/engine/planning.ts) accepts only numeric memory estimates and flags. It never needs the model's address, ID or API key. Local model discovery is explicit and independent of the index scan.
