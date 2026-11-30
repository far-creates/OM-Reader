# OM PDF Reader application code

All application source, static UI assets, OM Reader PNG/ICO branding, and the `desktop.py` native window host live here. `desktop.py` keeps the window's saved settings in `webview-profile/`, logs startup to `desktop.log`, and also gives the window its Windows taskbar identity so it can be pinned with the correct icon. The Python virtual environment is also created here. User data remains in the sibling portable `Data` directory unless a different location is configured.
