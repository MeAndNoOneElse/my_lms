"""KDE/KWin 6 foreground collector (only starts when passed --desktop)."""
import asyncio
from pathlib import Path
import re

SCRIPT = "semesterleague-local-activity"
SERVICE = "org.semesterleague.LocalTracker"


def app_label(value):
    value = str(value).strip().removesuffix(".desktop")
    return value if re.fullmatch(r"[\w][\w .+@:-]{0,99}", value) else None


class IdleWatch:
    def __init__(self):
        from pywayland.client import Display
        from pywayland.protocol.ext_idle_notify_v1 import ExtIdleNotifierV1
        from pywayland.protocol.wayland import WlSeat
        self.display = Display()
        self.display.connect()
        try:
            self.registry = self.display.get_registry()
            announced = {}
            def add_global(_, ident, interface, version):
                announced.setdefault(interface, ident)
            self.registry.dispatcher["global"] = add_global
            self.display.roundtrip()
            self.seat = self.registry.bind(announced["wl_seat"], WlSeat, 1)
            self.notifier = self.registry.bind(announced["ext_idle_notifier_v1"], ExtIdleNotifierV1, 1)
            self.notification = self.notifier.get_idle_notification(60_000, self.seat)
            self.idle = False
            self.notification.dispatcher["idled"] = lambda _: self.mark(True)
            self.notification.dispatcher["resumed"] = lambda _: self.mark(False)
            self.display.roundtrip()
        except Exception:
            self.display.disconnect()
            raise

    def mark(self, idle):
        self.idle = idle

    def readable(self):
        try:
            self.display.read()
            self.display.dispatch()
        except Exception:
            self.idle = True
            asyncio.get_running_loop().remove_reader(self.display.get_fd())

    def close(self):
        asyncio.get_running_loop().remove_reader(self.display.get_fd())
        self.display.disconnect()


async def collect(store, stop):
    from dbus_next.aio import MessageBus
    from dbus_next.constants import RequestNameReply
    from dbus_next.service import ServiceInterface, method

    active = None
    idle = True
    bus = await MessageBus().connect()
    kwin = None
    own_script = False
    idle_watch = None

    class Activity(ServiceInterface):
        def __init__(self):
            super().__init__(SERVICE)

        @method()
        def Foreground(self, app: 's'):
            nonlocal active
            active = app_label(app)
            store.pulse("app", active if not idle else None)

    try:
        if await bus.request_name(SERVICE) != RequestNameReply.PRIMARY_OWNER:
            raise RuntimeError("Другой трекер уже подключён к KWin")
        bus.export("/Activity", Activity())
        idle_watch = IdleWatch()
        asyncio.get_running_loop().add_reader(idle_watch.display.get_fd(), idle_watch.readable)
        desc = await bus.introspect("org.kde.KWin", "/Scripting")
        kwin = bus.get_proxy_object("org.kde.KWin", "/Scripting", desc).get_interface("org.kde.kwin.Scripting")
        if await kwin.call_is_script_loaded(SCRIPT):
            raise RuntimeError("В KWin уже загружен скрипт трекера; двойной учёт отключён")
        script_id = await kwin.call_load_script(str(Path(__file__).with_name("kwin-focus.js").resolve()), SCRIPT)
        if script_id < 0:
            raise RuntimeError("KWin не загрузил скрипт")
        own_script = True
        # Run only our script, not the Scripting.start() method for all loaded scripts.
        script_path = f"/Scripting/Script{script_id}"
        desc = await bus.introspect("org.kde.KWin", script_path)
        script = bus.get_proxy_object("org.kde.KWin", script_path, desc).get_interface("org.kde.kwin.Script")
        await script.call_run()
        desc = await bus.introspect("org.freedesktop.ScreenSaver", "/ScreenSaver")
        saver = bus.get_proxy_object("org.freedesktop.ScreenSaver", "/ScreenSaver", desc).get_interface("org.freedesktop.ScreenSaver")
        store.desktop_status = "KDE / Wayland подключён"
        while not stop.is_set():
            try:
                idle = await asyncio.wait_for(saver.call_get_active(), 2) or idle_watch.idle
            except Exception:
                idle = True
            store.desktop_idle = idle
            store.pulse("app", active if not idle else None)
            await asyncio.sleep(3)
    finally:
        store.desktop_idle = True
        if idle_watch is not None:
            idle_watch.close()
        if own_script:
            try:
                await asyncio.wait_for(kwin.call_unload_script(SCRIPT), 3)
            except Exception:
                pass
        bus.disconnect()


def run(store, stop):
    try:
        asyncio.run(collect(store, stop))
    except Exception as e:
        store.desktop_status = "Не подключён к KDE/KWin 6: " + type(e).__name__
