# YouTube Unfinished Feed

A small cross-browser (Chrome + Firefox) WebExtension that surfaces unfinished videos from History and videos from Watch Later on the YouTube home page. Choose between replacing the home feed entirely or showing a "Continue watching" shelf on top of it, from the toolbar popup.

## Load in Chrome

1. Open `chrome://extensions`.
2. Enable `Developer mode` (top right).
3. Click `Load unpacked` and select this folder.
4. Open `https://www.youtube.com/` while signed in.

## Load in Firefox

1. Open `about:debugging#/runtime/this-firefox`.
2. Click `Load Temporary Add-on`.
3. Select `manifest.json` from this folder.
4. Open `https://www.youtube.com/` while signed in.

## Features

- Stats header: how many videos are left to watch and total remaining watch time.
- Per-video badge showing how long it has been sitting in your queue (tracked locally from when the extension first saw it).
- Per-card "Mark watched" / "Not interested" that **removes the video from your real YouTube** (Watch Later item or watch history), with an **Undo**. If the YouTube call fails, the video is still hidden from this feed locally.

## Notes

- The extension uses your current YouTube browser session and fetches YouTube pages locally.
- There is no external server, API key, or account connection. Removals call YouTube's own InnerTube endpoints, signed with your existing session, same as the YouTube web app.
- YouTube page data is private and can change, so parsing may need updates if YouTube changes its renderer shape.

## Development

Run parser tests:

```sh
npm test
```
