# PeerChat

A serverless **peer-to-peer** chat room and instant messenger for Windows, styled after
the classic late-90s desktop messengers and online-service chat rooms.

* No company server, no account, no cloud: the program runs entirely on each user's PC
  and talks directly to other users' PCs.
* 5 built-in chat rooms, each with sub rooms for deeper topics. New users land in
  Town Square right after signing on, and the Buddy List opens on a **Chat Rooms**
  tab that shows how many people are chatting in each room.
* Create your own public or private rooms and share them as `.pchat` room files
  (they work like torrent files, but for chat rooms).
* Buddy List with groups, online/away/offline status, sign-on sounds, away messages
  with auto-responses, typing indicator, text formatting and smileys.
* Every user has a permanent unique ID plus a nickname ("screen name"). Duplicate
  nicknames get a sequential number: `Sam`, `Sam1`, `Sam2`, ...
* Built-in protection against bots and spam (see below).

## Downloads (after building)

`npm run dist` produces, in `dist/`:

| File | What it is |
| --- | --- |
| `PeerChat-Setup-1.1.0.exe` | Normal Windows installer (per-user, lets you choose the folder, adds Start-menu and desktop shortcuts, registers `.pchat` files) |
| `PeerChat-1.1.0.msi` | MSI package for IT / Group Policy deployment (per-machine) |
| `PeerChat-1.1.0-portable.exe` | Runs without installing (e.g. from a USB stick) |

To let people download it from the internet, upload these files somewhere public,
for example a GitHub Release, your own website, or a file-sharing service.

**Before you publish:**

* The builds are **not code-signed**, so Windows SmartScreen will warn
  "Windows protected your PC" (users click *More info → Run anyway*). To remove the
  warning, buy a code-signing certificate and set `CSC_LINK` / `CSC_KEY_PASSWORD`
  (or `win.certificateFile`) before building.
* On first start Windows Firewall may ask whether PeerChat may use the network.
  Users should click **Allow** for private networks.

## The built-in rooms

| Room | Sub rooms |
| --- | --- |
| Town Square (General) | Introductions, Off-Topic, News & Current Events, Late Night |
| Tech Talk (Computing) | Programming, PC Building & Hardware, Gaming, Phones & Gadgets, Help Desk |
| Music Lounge (Entertainment) | Rock & Alternative, Hip-Hop & R&B, Country, Electronic & Dance, 80s & 90s Throwbacks |
| Sports Arena (Sports) | Football, Basketball, Baseball, Soccer, Fantasy Leagues |
| Hobbies & Interests (Lifestyle) | Movies & TV, Books & Writing, Cooking & Food, Outdoors & Travel, Arts & Crafts |

Anyone inside a room can add a new sub room (**New Sub Room…**); everyone in the
main room sees it appear in their list.

## How it works

* **Network:** [Hyperswarm](https://github.com/holepunchto/hyperswarm), a distributed
  hash table (DHT) with UDP hole punching, the same family of technology as
  BitTorrent's DHT. All connections are end-to-end encrypted (Noise protocol).
* **Identity:** on first launch each PC creates an Ed25519 key pair
  (`%APPDATA%\PeerChat\identity.json`). The public key *is* the user's unique ID,
  and it is cryptographically proven on every connection, so IDs cannot be faked.
  Back up `identity.json` to keep your ID on a new PC.
* **Room files (`.pchat`):** a small JSON file with the room's name, description,
  sub rooms and a random 256-bit key. The key is hashed into the DHT "topic" for the
  main room and each sub room, so only people who hold the file can find the room.
  Peers also prove they hold the key (HMAC) before they are trusted as members.
  * *Public* rooms are additionally announced in the Public Room Directory.
  * *Private* rooms are never announced; share the file only with people you invite.
* **Room messages** are signed by their author and relayed between room members, so
  a message reaches everyone even if not every pair of users can connect directly.
  New arrivals receive the last few dozen messages from people already in the room.
  Nothing is stored on any server; room history only exists in the memory of the
  people in the room.
* **Instant Messages** go directly to the other person's PC, found on the DHT by
  their ID. IM conversations are not written to disk.
* **Nicknames:** every client keeps a directory of signed nickname claims. The
  earliest claim to a name wins; anyone else who picked the same name automatically
  becomes `Name1`, `Name2`, ... and is told about the change.

### Keeping robots out

A peer-to-peer network has no server that could block bots, so PeerChat uses
several layers that make automated abuse slow and expensive:

1. **"Are you a person?" picture check** at every sign on. The picture is drawn
   by the program itself (warped letters, noise lines) and the answer never exists
   inside the window, where an automation script could read it. Answers typed
   impossibly fast are refused, each picture works once, and repeated wrong
   answers lock sign on for a while.
2. **Proof-of-work ID stamps.** Before another PeerChat will talk to you, your ID
   must carry a stamp that takes a few seconds of computing to create (once per ID,
   made automatically at first sign on). Checking a stamp is instant. Every peer
   hangs up on IDs without one, and every room message and IM carries it, so even a
   bot that skips the app and speaks the protocol directly has to pay for each fake
   user it creates.
3. **Flood limits enforced by everyone.** Each user may post about 8 room messages
   per 10 seconds, 10 IMs per 10 seconds and 3 new sub rooms per minute. Peers drop
   and refuse to relay anything over those limits, and the app stops you from
   repeating the same message over and over.
4. **No remote control.** The installed app refuses to start with debugging or
   automation switches (`--remote-debugging-port`, `--inspect`, ...), its
   windows cannot open developer tools, and Electron's "run as Node" and
   code-injection options are switched off with fuses.
5. **Ignore** anyone from the chat room or IM window.

These measures make bots costly and slow; they cannot make them impossible.

Version 1.1.0 changed the network protocol (ID stamps), so 1.1 and 1.0 cannot
talk to each other. Everybody should update to 1.1.0.

Everything a user has (ID, buddy list, rooms, settings) lives in
`%APPDATA%\PeerChat\`. The program has no connection to any AI service.

### Bootstrap nodes

A new PeerChat finds the DHT through Hyperswarm's public bootstrap nodes (the same
ones every Hyperswarm app uses). To run a completely private network instead, start
your own `hyperdht` bootstrap node and list it in `%APPDATA%\PeerChat\settings.json`:

```json
"bootstrap": [{ "host": "203.0.113.10", "port": 49737 }]
```

## Building from source

Requirements: Windows 10/11 and Node.js 20 or newer.

```powershell
npm install
npm test            # P2P engine tests on a private local network
npm start           # run the app
npm run start:second  # a second copy with its own identity, to chat with yourself
npm run dist        # build the .exe installer, .msi and portable .exe into dist\
npm run smoke       # check the built app's hardening, then drive the app end to end
                    # on a private local network (sets PEERCHAT_TEST_HUMAN=1, which
                    # skips the picture check in the development build only)
```

`npm run icon` regenerates `build/icon.ico` from `src/renderer/assets/logo.svg`.

### Project layout

```
src/main/main.js        Electron main process: windows, settings, IPC
src/main/network.js     P2P engine (no Electron dependency)
src/main/roomfile.js    .pchat room file format and topic derivation
src/main/nicknames.js   screen name rules and duplicate numbering
src/main/pow.js         proof-of-work ID stamps
src/main/captcha.js     "Are you a person?" picture check
src/main/default-rooms/ the 5 built-in rooms
src/renderer/           Sign On, Buddy List, Chat Room, IM and Find a Chat windows
test/                   automated tests
scripts/                icon generator, screenshot helper, packaged-app smoke test
```

## Limits worth knowing

* Very busy rooms (hundreds of people) work, but every message is relayed to
  everyone in the room, so traffic grows with the size of the room. Sub rooms keep
  busy topics manageable.
* Somebody must be online in a room for newcomers to see its recent history.
* Public rooms you create stay in the directory only while you (or people inside
  the room) are online. The room file always works.
