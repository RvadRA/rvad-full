# RetailOS AI Cashier — Realtime voice mode

## Required server configuration

Set `OPENAI_API_KEY` in the backend deployment environment (Render/Vercel server environment, or the local `.env`). Never put this key in `VITE_*` variables, frontend code, or a committed file. The browser sends microphone audio over WebRTC; the authenticated backend creates the Realtime session and keeps the standard API key private.

The current implementation uses the OpenAI Realtime API with:
- speech-to-speech WebRTC (no repeated Web Speech API restart loop);
- Russian voice instructions and a spoken welcome after session startup;
- semantic voice activity detection for natural turn-taking;
- a visible animated orb with Listening / Thinking / Speaking / Error states;
- a server-side POS command interpreter as a function tool. Product/cart/customer/payment changes still pass through the existing authenticated validation endpoint;
- explicit end-call cleanup for the peer connection, data channel, and microphone tracks.

## Manual acceptance checks (Android Chrome/PWA and desktop Chrome)

1. Confirm the deployment has `OPENAI_API_KEY` configured and the API is served over HTTPS.
2. Open POS → AI Cashier → Start conversation; grant microphone permission.
3. Confirm the assistant speaks the welcome message without requiring a second tap.
4. Speak multiple phrases with pauses. The microphone should remain connected; there must be no repeating OS microphone connect/disconnect sound.
5. Interrupt the assistant while it speaks; confirm voice activity detection handles the interruption naturally.
6. Ask a general question and confirm an audible answer and visible transcript.
7. Say “добавь [товар] в количестве [число]”; confirm the POS tool flow validates the product and updates the cart only when the existing interpreter returns a valid action.
8. Try an ambiguous/nonexistent product; confirm the assistant asks for clarification and does not change the cart.
9. End the conversation; confirm microphone privacy indicator turns off and no audio continues.
10. Deny microphone permission and test network/API-key failures; the UI must show a readable error and allow retry.

## Safety boundaries

The voice model does not directly write to PostgreSQL, charge a customer, or finalize a sale. POS mutations are routed through the existing authenticated cashier interpreter. Checkout remains a manual cashier action. Realtime voice requires internet access and an OpenAI project key with Realtime API access.

## Known verification boundary

CI can validate TypeScript and production bundling, but cannot validate microphone permission, Android WebRTC audio routing, acoustic echo, or the deployed API key. Do not mark the Android voice acceptance checks complete until a real device test has passed.
