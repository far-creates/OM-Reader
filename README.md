# OM PDF Reader

**A local-first PDF reader for focused reading, study sessions, and optional Gemini AI assistance.**

OM PDF Reader is a portable Windows desktop app for people who want to read PDFs with fewer distractions. Focus on one region at a time, annotate without changing the original file, track reading sessions, and ask questions about selected document text with your own Google AI Studio API key.

> AI features are optional. Reading, search, annotations, notes, notebooks, and reading statistics work locally without an AI key. Google AI Studio offers a free API tier for eligible models and usage; availability, quotas, and terms can change. Check [Google AI Studio](https://aistudio.google.com/) for current details.

## Why OM PDF Reader

- **Focused reading:** crop and magnify a paragraph, equation, table, or figure in Focus mode.
- **Reading habit tracking:** run customizable Pomodoro sessions and review a GitHub-style daily heatmap.
- **Useful annotations:** highlight, underline, draw, pin notes, and collect clips without editing the source PDF.
- **Optional Gemini study help:** use your own Google AI Studio key for document or cropped-region questions.
- **Local-first by design:** app data is stored on your computer; AI requests go directly to Google only when you send a prompt.
- **Portable Windows setup:** launch from a folder with `Start Reader.bat`; keep app data beside it or choose another drive.

## Quick start

### Install (recommended)

1. Download **OM-PDF-Reader-<version>-setup.exe** from the [latest release](https://github.com/far-creates/OM-Reader/releases/latest).
2. Run it and choose the folder you want the app in. No administrator rights are needed.
3. The installer puts the app there with your shortcuts and starts it. The setup file is small: it downloads the app's own files from the matching GitHub release while it installs. Python is not required, and the Microsoft Edge WebView2 runtime is installed automatically if the machine lacks it.
4. Open a PDF by browsing, dragging it into the reader, or using the app's open control.

Your PDFs index, annotations and research database live in a `Data` folder beside the installed app, so they survive updates and uninstalling.

### Run from source

Requirements: Windows 10 or 11, Python 3.10 - 3.13 on `PATH`, and internet access on first launch. The Microsoft Edge WebView2 runtime is normally already present on Windows 10/11.

1. Clone the repository:

   ```powershell
   git clone https://github.com/far-creates/OM-Reader.git
   cd OM-Reader
   ```

2. Double-click **Start Reader.bat**. On first launch it creates `Code\.venv` and installs the packages in `Code\requirements.txt`.
3. If the desktop window cannot start, the launcher opens the reader in your default browser and writes the reason to `Code\desktop.log`; the installed version above does not have this limitation.

## Focused reading tools

### Crop & Focus

Press **C** and drag over a page region to isolate and magnify it. Add a title or emoji, make notes, annotate, or ask Gemini about the crop. For scanned PDFs, image-based crop questions can still work even when the PDF has no selectable text.

### Pomodoro and reading history

Start a timed reading session, associate it with a customizable topic, and review sessions by date or document. The reading heatmap summarizes consistency over time. Sessions and preferences are stored locally.

### Annotations and notebooks

Highlight, underline, draw, erase, pin draggable notes, and collect material in cross-document notebooks. These changes are stored separately from the PDF; the original file is not rewritten.

## Gemini with Google AI Studio

1. Create an API key in [Google AI Studio](https://aistudio.google.com/apikey).
2. In OM PDF Reader, open **Settings → Gemini accounts**, name the account, and add the key.
3. Open the AI Chat sidebar for document questions, or use the Gemini tab in Crop & Focus for a selected region.

The app sends the selected page text, crop image/text, and relevant conversation to Google's API when you choose to send a prompt. The key is kept in local settings and is not included in the browser UI. Google controls model availability, quotas, pricing, and data handling; review the current [Gemini API terms](https://ai.google.dev/gemini-api/terms) before sending sensitive material. A free tier may have usage limits and different data terms from paid usage.

## Privacy and local data

PDF viewing, text search, annotations, crops, notes, notebooks, Pomodoro tracking, and heatmaps run on your machine. The app has no OM-hosted account service. Network access is used for first-run package installation and, only when requested, direct Gemini API calls. API behavior and Google's terms are subject to Google's policies.

User data belongs in `Data/` and should not be committed. Do not share your settings or API key. Back up the data folder using the in-app storage controls or your preferred backup tool.

## Project layout

```text
OM Reader/
├── Start Reader.bat       # Windows launcher
├── VERSION
├── README.md
├── Code/
│   ├── app.py             # Flask app and local routes
│   ├── desktop.py         # Native WebView desktop launcher
│   ├── pdf_service.py     # PDF operations
│   ├── storage.py         # Local data handling
│   ├── plugins/           # Python feature modules
│   └── static/            # HTML, CSS, JavaScript, icons
└── Data/                  # Local user data; excluded from Git
```

## Developer notes

The app uses Python, Flask, PyMuPDF, pywebview, and plain HTML/CSS/JavaScript. There is no frontend build step. Dependencies are listed in [`Code/requirements.txt`](Code/requirements.txt). Feature modules live in `Code/plugins/` and `Code/static/js/plugins/`.

To run the Flask app in a browser during development, activate the environment created by the launcher and run:

```powershell
Code\.venv\Scripts\python.exe Code\app.py
```

## Keyboard shortcuts

| Shortcut | Action |
| --- | --- |
| `N` / `P` | Next / previous page |
| `+` / `-` | Zoom in / out |
| `Ctrl+F` | Search the open PDF |
| `C` | Start Crop & Focus selection |
| `V` / `H` / `U` / `D` / `E` | Select, highlight, underline, draw, erase |
| `Ctrl+Z` | Undo the last annotation stroke |
| `Esc` | Close focus/dashboard/board or cancel the current action |

## Troubleshooting

- **The app does not open:** check Python is on `PATH`, WebView2 is installed, and review `Code\desktop.log`.
- **A custom data drive is unavailable:** reconnect it before starting the reader or change the data location in Settings.
- **Gemini rejects a request:** check the API key, model availability, and current quota in AI Studio.
- **Text chat has no useful content:** scanned PDFs may not contain a selectable text layer; use Crop & Focus image chat where appropriate.

## License

No license file is currently included. Until a license is added, all rights are reserved and reuse or redistribution is not automatically permitted. OM PDF Reader is independent and is not affiliated with Google. Google, Gemini, and Google AI Studio are trademarks of Google LLC.
