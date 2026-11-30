"""Server-side plugin loader.

Every file `plugins/<name>.py` that defines a function `register(app, svc)` is loaded
automatically at startup (files starting with _ are ignored).
"""
import importlib
import pkgutil


def load_plugins(app, svc):
    loaded = []
    for info in pkgutil.iter_modules(__path__):
        if info.name.startswith("_"):
            continue
        module = importlib.import_module(f"{__name__}.{info.name}")
        if hasattr(module, "register"):
            module.register(app, svc)
            loaded.append(info.name)
    return loaded
