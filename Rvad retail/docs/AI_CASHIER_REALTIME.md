# RetailOS AI Cashier — Gemini Live voice mode

## Required server configuration

The backend uses the existing `GEMINI_API_KEY` environment variable. No OpenAI key or additional provider credential is required. Keep the Gemini key on the server; the browser receives only a short-lived, single-use Gemini Live token from the authenticated backend.

The implementation uses the Gemini Live API with:
- continuous bidirectional audio over a stateful WebSocket;
- native Gemini speech output and Russian-language instructions;
- voice activity detection for natural turn-taking;
- a spoken welcome after the Live session setup completes;
- an animated Listening / Thinking / Speaking / Error indicator;
- Gemini function calling routed into the existing authenticated POS cashier interpreter;
- explicit cleanup of WebSocket, microphone stream, and audio contexts.

Current model configured: `gemini-3.8-live`. Availability and quota depend on the Google AI project associated with `GEMINI_API_KEY`.

## Manual acceptance checks (Android Chrome/PWA and desktop Chrome)

1. Confirm the deployment has `GEMINI_API_KEY` configured on the backend.
2. Open POS → AI Cashier → Start conversation; grant microphone permission.
3. Confirm Gemini speaks the welcome message after the session setup completes, without a second tap.
4. Speak multiple phrases with pauses. The microphone should remain connected without repeated OS microphone connect/disconnect sounds.
5. Interrupt Gemini while it speaks; confirm voice activity detection handles interruption.
6. Ask a general question and confirm audible output and visible transcripts.
7. Say “добавь [товар] в количестве [число]”; confirm the existing POS interpreter validates the product and updates the cart only for a valid result.
8. Try an ambiguous or nonexistent product; confirm clarification and no unintended cart mutation.
9. End the conversation; confirm microphone privacy indicator turns off and no audio continues.
10. Deny microphone permission and test network/API-key/model-access failures; confirm readable errors and retry.

## Safety boundaries

The model does not directly write to PostgreSQL, charge a customer, or finalize a sale. POS mutations are routed through the existing authenticated cashier interpreter. Checkout remains a manual cashier action. Realtime voice requires internet access and Gemini Live API availability for the configured Google AI project.

## Verification boundary

CI can validate TypeScript and production bundling, but cannot validate microphone permission, Android WebSocket audio routing, acoustic echo, or the configured Gemini key's Live API entitlement. Do not mark the Android voice acceptance checks complete until a real device test has passed.
