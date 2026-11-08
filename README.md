<div align="center">

# 🍿 MaggieWatch

**Watch your downloaded movies together with friends — perfectly in sync, over the internet, for free.**

Stream a movie that lives **on your own machine** to friends anywhere. Synced play / pause / seek,
live chat, presence, emoji reactions, and WhatsApp-style **end-to-end encrypted view-once photos**.

Next.js · Supabase · ffmpeg · Cloudflare Tunnel

</div>

---

## ✨ Features

- **Synced playback** — the host controls play / pause / seek; everyone follows within ~1s, with automatic drift correction.
- **Join by code** — create a room, share a 6-character code, friends hop in.
- **Built-in movie converter** — drop a `.mkv` / `.avi` / `.mp4` and it's transcoded to a browser-playable MP4. Smart: a fast *remux* when possible, a full *transcode* when the file needs it (with a decode-validation step that auto-fixes broken downloads).
- **Dual / multi audio** — movies with multiple audio tracks (e.g. English + Hindi) get a per-language MP4 rendition at convert time, and the player shows a language switcher. Changing the language is **synced to everyone in the room**.
- **Live chat** with history, **reply-to-message** (WhatsApp-style quotes), **typing indicators**, and **floating emoji reactions**.
- **Encrypted chat** — message bodies are encrypted in the browser (**AES-256-GCM**, key derived from the room code via PBKDF2) so the database only ever stores ciphertext.
- **Presence with a "watching" indicator** — the host can tell who's actually watching vs. who has the tab in the background (green dot → **amber** when a viewer tabs away).
- **Pop-out chat** — chat lives in its own panel; while it's closed, new messages surface as toast popups with an unread badge.
- **View-once encrypted photos** — send a photo that each person can open exactly once. Encrypted in the browser with **AES-256-GCM**; the server only ever stores ciphertext. Send from **camera** or **gallery**.
- **Host controls** — guests can't hijack playback; the host can **end the party**, returning everyone home.
- **Free & self-hosted** — runs on your PC, exposed via a free Cloudflare Tunnel. No cloud video bills.
- **Responsive** — works on desktop and mobile.

---

## 🧠 How it works

A full movie is far too big to upload to a free host. So MaggieWatch flips the model: **the app runs on your machine** (which already has the movie and ffmpeg), and a free **Cloudflare Tunnel** gives your friends a public URL. Only tiny sync/chat messages go through Supabase's free tier — the heavy video bytes stream straight from your disk.

```
                Your PC  ──  npm run dev  +  the movie  +  ffmpeg
                   │
                   ├── cloudflared tunnel ──►  https://xxxx.trycloudflare.com  ◄── friends open this
                   │                                   │
                   │            video bytes  ──────────┘   (HTTP range / seeking, from your disk)
                   │
                   └── play/pause/seek · chat · reactions · presence
                                   │
                              Supabase Realtime (free)
```

> **The only real limit is your home upload bandwidth** — not money. ~5–8 Mbps up is comfortable for 1080p.

---

## 🛠 Tech stack

| Layer | Choice |
|---|---|
| Frontend / server | **Next.js 14** (App Router, TypeScript) |
| Styling / UI | Tailwind CSS, **lucide-react** icons, **framer-motion** animations |
| Realtime + DB | **Supabase** (Postgres + Realtime; free tier) |
| Video processing | **ffmpeg / ffprobe** (local) |
| Public access | **cloudflared** (free quick tunnel) |
| Crypto | Web Crypto API (AES-256-GCM) for view-once photos |

---

## 📋 Prerequisites

- **Node.js 18+** and **npm**
- **ffmpeg** + **ffprobe** on your `PATH` — check: `ffmpeg -version`
- **cloudflared** (only needed to invite remote friends):
  - Arch: `sudo pacman -S cloudflared` · macOS: `brew install cloudflared`
  - Others: <https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/>
- A free **Supabase** project: <https://supabase.com>

---

## 🚀 Setup

### 1. Clone & install

```bash
git clone https://github.com/9u3u3/maggie-watch.git
cd maggie-watch
npm install
```

### 2. Set up Supabase

1. Create a project at [supabase.com](https://supabase.com).
2. Open **SQL Editor** and run the entire contents of [`supabase/schema.sql`](supabase/schema.sql). *(This one file creates everything — tables, security policies, realtime, triggers. Safe to re-run.)*
3. Go to **Project Settings → API** and copy your **Project URL**, **anon** key, and **service_role** key.

### 3. Configure environment

```bash
cp .env.example .env
```

Fill in your keys:

```env
NEXT_PUBLIC_SUPABASE_URL=https://YOUR-PROJECT.supabase.co
NEXT_PUBLIC_SUPABASE_ANON_KEY=your-anon-key
SUPABASE_SERVICE_ROLE_KEY=your-service-role-key
```

### 4. Run

```bash
npm run dev          # http://localhost:3069
```

---

## 🎬 Add & convert a movie

1. Drop a movie file into **`media/source/`** (`.mkv`, `.avi`, `.mp4`, `.mov`, …).
2. Open **<http://localhost:3069/library>** → click **Convert**.
3. Watch the progress (also logged in your terminal). When it says **✓ Ready**, it's playable.

> Prefer the terminal? `npm run convert "Your Movie.mkv"` does the same and updates the database.

**Why convert?** Files from download sites are often `.mkv`/`.avi`, or use codecs (HEVC, 10-bit H.264, HE-AAC) or subtly broken bitstreams that browsers refuse to play. The converter probes the file, copies streams when they're already browser-safe, validates the result, and falls back to a clean H.264 + AAC-LC transcode when needed.

---

## 🌐 Invite friends (Cloudflare Tunnel)

Open **two terminals**:

```bash
# Terminal 1 — the app
npm run dev

# Terminal 2 — the public tunnel
npm run tunnel       # = cloudflared tunnel --url http://localhost:3069
```

The tunnel prints a URL like `https://random-words.trycloudflare.com`. **Share that URL** (not `localhost`) with your friends. Keep both terminals open for the whole session.

> The quick-tunnel URL changes each run. For a permanent URL, set up a free [named Cloudflare tunnel](https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/) (needs a Cloudflare account + a domain).

---

## 👥 Using the app

**Host:** open the tunnel URL → enter a nickname → pick a movie → **Create room** → share the **room code**.

**Guests:** open the same URL → enter a nickname → type the code → **Join** → tap **"Tap to join the watch party"** once (browsers require a click before playing audio). You'll auto-sync to the host.

In the room you can:
- 💬 **Chat** in real time
- 😂 send **emoji reactions** that float over the video
- 📸 send a **view-once photo** — tap the image icon → **Take photo** (camera) or **Choose from gallery**
- 👑 (host) **End** the party — everyone is returned to the home page

---

## 🔐 Security notes

- **Chat messages are encrypted at rest.** Each message body is encrypted in the browser with **AES-256-GCM**; the key is derived from the **room code** (via PBKDF2) and is never stored. The `messages.body` column only ever holds ciphertext. Honest threat model: the room code *is* the shared secret, so anyone you give the code to can read the chat — which is the point. What this buys you is that DB inspection, backups, or an accidental leak don't expose what people said.
- **View-once photos are end-to-end encrypted.** The image is encrypted in the sender's browser with a random **AES-256-GCM** key before upload. The server and disk only ever hold **ciphertext** — never the actual photo. The key travels in the (access-controlled) database, separate from the blob.
- **View-once is enforced server-side**: the encrypted blob is served at most once *per person*; a second attempt returns `410 Gone`. (Like WhatsApp, it can't stop a determined screenshot — view-once is best-effort.)
- **Database access** uses Supabase Row Level Security with **permissive policies** suitable for a friends-only app (anyone with the anon key can read/write). Tighten these in `supabase/schema.sql` if you expose it more widely.
- **Never commit your `.env`** — it holds your `service_role` key. It's already git-ignored.

---

## 📁 Project structure

```
media/
  source/        ← drop downloaded movies here
  converted/     ← web-ready .mp4 output (git-ignored)
  uploads/       ← encrypted view-once image blobs (git-ignored)
scripts/
  convert.mjs    ← CLI movie converter
supabase/
  schema.sql               ← run this once in the Supabase SQL editor
  migrations/               ← incremental DB changes (for existing installs)
src/
  app/
    page.tsx               ← home (create / join)
    library/               ← convert & manage movies
    room/[code]/           ← the watch room
    api/
      stream/[movieId]/    ← range-based video streaming
      convert/             ← start conversion + poll status
      movies/ source-files ← listings
      image/               ← encrypted upload + view-once serve
  components/              ← VideoPlayer, Chat, PresenceList, Reactions, CameraCapture
  lib/                     ← supabase clients, ffmpeg, sync protocol, crypto, identity
```

---

## 🧰 Scripts

| Command | What it does |
|---|---|
| `npm run dev` | Start the app on `:3069` |
| `npm run build` / `npm run start` | Production build / serve |
| `npm run convert "file.mkv"` | Convert a movie from the CLI |
| `npm run tunnel` | Expose the app via Cloudflare Tunnel |

---

## 🩹 Troubleshooting

| Symptom | Fix |
|---|---|
| `Missing NEXT_PUBLIC_SUPABASE_URL` | Fill `.env` and restart `npm run dev` |
| Library shows no files | Files must be in `media/source/` with a video extension |
| Movie won't play / "corrupt" on seek | Click **Re-convert** in Library (forces a full clean transcode) |
| Conversion stuck on error | Hover the **Retry** chip for the ffmpeg message |
| Guest video won't start | They must tap the **"Tap to join"** overlay once |
| Camera option does nothing | Camera needs **https** (the tunnel) or **localhost**, plus browser permission |
| Photo won't open | Make sure `supabase/migrations/002_view_once_images.sql` is applied (or just (re)run `schema.sql`) |
| No language switcher on a dual-audio movie | Apply `supabase/migrations/003_audio_tracks.sql`, then **Re-convert** the movie in Library so the extra audio renditions are generated |
| Friends can't connect | Ensure `cloudflared` is running and they use the **tunnel URL**, not localhost |
| Stale data after re-converting | Hard-refresh the browser (`Ctrl+Shift+R`) to clear the media cache |

> **Tip:** don't run `npm run build` while `npm run dev` is running — they share the `.next/` cache and can corrupt it. Use a separate `NEXT_DIST_DIR` if you need to.

---

## ⚠️ Limitations

- Playback smoothness depends on your **upload bandwidth**.
- Quick-tunnel URLs are **temporary** (new one each run).
- Subtitles aren't burned in (yet).
- Identity is a simple nickname + per-browser id — there's no real authentication.

---

## 📄 License

[GNU GPLv3](LICENSE) — free to use, study, modify, and share. Derivative works must also be released under the GPL.

<div align="center"><sub>Built for movie nights. 🎥</sub></div>
