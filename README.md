# boku-sync

boku-sync is an unofficial userscript for users of [BOKU](https://boku.ac.at)'s public systems [BOKUlearn](https://learn.boku.ac.at), [BOKUonline](https://online.boku.ac.at) and [Bokuwiese](http://www.bokuwiese.at). It saves course files and course data from these sites to one local folder, with one folder per course, and reports what is new.

## What it does

| Site | What is saved |
| --- | --- |
| BOKUlearn ([Moodle](https://github.com/moodle/moodle)) | course materials, forums, quiz overviews, deadlines, one PDF per course website |
| BOKUonline | course information, course documents (LV-Unterlagen), exam dates and deadlines (`_DATES.json`, `_DATES.ics`) |
| Bokuwiese | catalogs: exam-question PDFs (Prüfungsfragen) and uploaded study aids (Lernhilfen) |

All three sites write into one sync root:

```text
<sync root>/
├── _CHANGES.md, _DEADLINES.md        what changed, upcoming deadlines (all sites)
├── _sync/                            sync state, do not edit
├── <semester>/<number> <title>/      one folder per course, for example 2026W/ABCD1234 Example course/
│   └── Moodle/  BOKUonline/  Bokuwiese/   one subfolder per site
├── Moodle (other courses)/
└── Bokuwiese (other courses)/
```

The files the script writes itself, such as `_INDEX.md`, `_DEADLINES.md` and the course PDFs, are in English with dates written as YYYY-MM-DD; course content and the names the sites use stay as the sites show them. A few folder and file names keep the sites' German terms so that they are easy to recognise: `BOKUonline/Unterlagen/` (course documents, LV-Unterlagen), and on Bokuwiese `Lernhilfen/` (study aids) and `Prüfungsfragen.pdf` (exam questions, name configurable).

## Requirements

- A userscript manager such as [Tampermonkey](https://www.tampermonkey.net) or [Violentmonkey](https://github.com/violentmonkey/violentmonkey).
- To write into a folder directly: a Chromium-based browser on an https page. Elsewhere, for example in Firefox or on Bokuwiese (plain http), you need the receiver, which needs Python 3 (standard library only). Without either, files go to the browser's downloads folder.
- To rebuild the userscript: Node.js 18 or newer. No dependencies.

## Install

1. Install a userscript manager.
2. Open [`dist/boku-sync.user.js`](dist/boku-sync.user.js) in its raw view; the userscript manager offers to install it.
3. Optional: start the receiver.

   ```sh
   python3 src/boku_sync_receiver.py --root ~/boku-sync
   ```

   To start it on every login as a systemd user service:

   ```sh
   sh scripts/install-receiver-service.sh ~/boku-sync
   ```

   The installer prints a token; enter it once in the panel under Settings, Receiver token.

To build the userscript from source, edit the modules in `src/` (never the bundle) and run:

```sh
node scripts/build.js           # write dist/boku-sync.user.js
node scripts/build.js --check   # exit 1 when dist/boku-sync.user.js does not match src/
```

## Usage

Log in to one of the sites and open the boku-sync panel at the bottom right. Choose where the files go (a folder on this computer, the receiver, or the browser's downloads folder) and press the sync button. Each run lists what is new in the panel and in `_CHANGES.md`.

If the downloads folder was used without subfolders on Bokuwiese, the flat file names can be moved into the sync root afterwards:

```sh
python3 scripts/unflatten.py <downloads folder> <sync root>             # show the plan
python3 scripts/unflatten.py <downloads folder> <sync root> --execute   # move the files
```

| Path | Contents |
| --- | --- |
| `src/sites/<site>/` | per site: `core.js` (what is saved, runs under Node.js) and `ui.js` (page detection, settings) |
| `src/browser/` | panel, storage and the three ways to save files |
| `src/layout.js`, `src/util.js` | folder layout and shared helpers |
| `src/boku_sync_receiver.py` | local receiver |
| `scripts/` | build script, receiver service installer, `unflatten.py` |
| `dist/boku-sync.user.js` | the built userscript |

## Configuration

Most settings are made in the panel of each site and stored by the userscript manager. The receiver is configured on the command line:

| Option | Default | Meaning |
| --- | --- | --- |
| `--root` | none | sync root; without it, pick the folder with "Choose folder…" in the panel |
| `--host` | `127.0.0.1` | address to listen on |
| `--port` | `8765` | port to listen on |
| `--token` | empty | shared secret; the panel sends it as `X-Sync-Token` |

- The panel's receiver URL defaults to `http://127.0.0.1:8765`.
- A folder picked in the panel is remembered in `$XDG_CONFIG_HOME/boku-sync/chosen-root.json` (default `~/.config/boku-sync/`), following the XDG Base Directory Specification. Delete the file to return to `--root`.
- `BOKU_SYNC_CHOOSER` names another folder dialog program for the receiver. It gets the current folder as its last argument and prints the chosen folder. Without it the receiver uses [zenity](https://gitlab.gnome.org/GNOME/zenity), [kdialog](https://invent.kde.org/utilities/kdialog), the macOS dialog, the Windows folder dialog (through Windows PowerShell, which is part of Windows), or [Tk](https://github.com/tcltk/tk).
- The systemd service reads `BOKU_SYNC_ROOT`, `BOKU_SYNC_PORT` and `BOKU_SYNC_TOKEN` from `$XDG_CONFIG_HOME/boku-sync/receiver.env` (default `~/.config/boku-sync/`); the installer's default sync root is `~/boku-sync`. After editing it, run `systemctl --user restart boku-sync-receiver`.
- BOKUonline sends times without a time zone. They are read as `Europe/Vienna`, the time zone of these systems (`TIMEZONE` in `src/sites/bokuonline/core.js`).

## Third-party

| Name | Link | License |
| --- | --- | --- |
| Adobe Core 14 AFM font metrics (Helvetica) | https://download.macromedia.com/pub/developer/opentype/tech-notes/Core14_AFMs.zip | APAFML; notice and attribution in src/sites/ADOBE-AFM-NOTICE.txt |
| BOKU | https://boku.ac.at | No license published |
| BOKUlearn | https://learn.boku.ac.at | No license published |
| BOKUonline | https://online.boku.ac.at | No license published |
| Bokuwiese | http://www.bokuwiese.at | No license published |
| DejaVu fonts | https://github.com/dejavu-fonts/dejavu-fonts | Bitstream-Vera (DejaVu changes public domain, Arev glyphs under the Arev Fonts license); downloaded at run time, not bundled |
| dejavu-fonts-ttf (package of the DejaVu TTF files, fetched through jsDelivr) | https://github.com/senotrusov/dejavu-fonts-ttf | Bitstream-Vera (the DejaVu fonts license; see the DejaVu fonts row) |
| jsDelivr | https://www.jsdelivr.com | Proprietary (terms: https://www.jsdelivr.com/terms) |
| kdialog | https://invent.kde.org/utilities/kdialog | GPL-2.0-or-later |
| Moodle | https://github.com/moodle/moodle | GPL-3.0-or-later |
| Tampermonkey | https://www.tampermonkey.net | Proprietary (terms: https://www.tampermonkey.net/eula.php) |
| Tk (tkinter) | https://github.com/tcltk/tk | TCL |
| Violentmonkey | https://github.com/violentmonkey/violentmonkey | MIT |
| zenity | https://gitlab.gnome.org/GNOME/zenity | LGPL-2.1-or-later |

## AI-generated

Every line of code in this repository, except the third-party components listed above, was generated by AI.

## Disclaimer

This project is not maintained. Issues, pull requests and questions will not be answered, and no updates are planned.
It is provided as is, without warranty of any kind. You use it entirely at your own risk and are solely responsible for how you use it, including compliance with all laws, terms of service and licenses that apply to you. SaibotiX accepts no liability for any damage, loss or legal consequence arising from its use.
Names of third-party projects, products and services are used only to identify them. This project is not affiliated with or endorsed by any of them.

## License

MIT, see [LICENSE](LICENSE). Third-party components keep their own licenses as listed above.
