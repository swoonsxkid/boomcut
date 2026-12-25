# BoomCut

Vertical editor for phone cuts. It holds the shot and only cuts when the picture actually changes. Discord ads, a Signal HUD, and a music bed are built in.

The chat preview closes on a timer. This copy does not.

## Run it on your computer

You need Node.js 22.

```bash
npm install
npm run dev
```

Then open http://localhost:8080

Voice and Sharpen call xAI only when you press those buttons. Set `XAI_API_KEY` in the environment if you want them. Without the key, the cutter, the sounds, and the Signal look still work.

`.grok/app-env.json` keeps sign-in off for this local copy. Do not commit a `.env` file.
