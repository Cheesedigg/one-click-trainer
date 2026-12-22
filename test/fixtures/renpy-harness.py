# Fake Ren'Py for tests: loads game/zz_cheesedigg.rpy the way Ren'Py runs an init python block,
# shows the main menu for ~1s, then "loads a save" and keeps running periodic callbacks.
import sys, types, time, textwrap
src = open(sys.argv[1]).read()
body = textwrap.dedent(src.split("init -999 python:\n", 1)[1])
class C(object): pass
config = C(); config.console = False; config.periodic_callbacks = []
preferences = C(); preferences.skip_unseen = False
store = types.ModuleType("store"); store.money = 100; store.love_points = 3; store.title = "hello"
state = {"menu": True}
class R(object):
    def get_screen(self, n): return object() if state["menu"] else None
    def restart_interaction(self): pass
g = {"config": config, "preferences": preferences, "store": store, "renpy": R()}
exec(body, g)
start = time.time()
while time.time() - start < 30:
    if time.time() - start > 1: state["menu"] = False
    for cb in config.periodic_callbacks: cb()
    time.sleep(0.03)
