'use strict';
// Item giver (0.10.628): find a Unity (Mono) game's item list and its own "give item" function from the game's code
// (Assembly-CSharp metadata, read-only), so CheeseDigg can list every item and give the one the player picks.
// Generic rules, no per-game data:
//   holder: a class with a static field of its own type (Inventory.Instance) that has an array or List of "item" objects;
//   item:   a class with a name text field (itemName / name / displayName...) and an id (int field or getXId()), else position;
//   give:   an instance method on the holder named add/give/spawn ... item, inputs only numbers and true/false, one of them
//           the item id and one the amount; switches named like showNotification get true, others false;
//   count:  a holder method taking one number and returning a number (getAmountOf... / count...), to check a give worked.
// Results are specs for the Unity helper (native/UnityGenericCommands.cpp ops 125-127). Nothing here runs game code.
const fs = require('node:fs'), path = require('node:path');
const META = (() => { try { return require('./unity-metadata.cjs'); } catch { return null; } })();
// 0.10.638 a picture path (iconPath: "Sprites/...") opens with Unity's own Resources.Load(path) in any game
const RESOURCES = { ns: 'UnityEngine', cls: 'Resources', method: 'Load', letters: 's' };
const READERS = fs.existsSync(path.join(__dirname, '../builder/unity-assemblies.cjs')) ? '../builder/' : '../developer/';
const ID = /^[A-Za-z_][A-Za-z0-9_`]{0,80}$/;
const NOT_NAME = /asset|scene|file|path|prefab|sprite|icon|anim|sound|model|bundle|class|type|audio|effect|^res/i;
const PLAYERISH = /inventor|player|bag|backpack|pocket|character|hero|avatar/i;
// 0.10.639 containers that are not the player's own bag: windows, crafting, shops, chests, temporary/mission storage...
const NOT_BAG = /gui|(^|[._])ui([._]|$)|[a-z]UI|craft|shop|chest|storage|vendor|trade|stash|box|container|additional|temp|mission|quest|mail|gift|npc|market|cart|bin|drop/;
const bagScore = s => (NOT_BAG.test(s) || /gui|craft|shop|chest|storage|stash|additional|temp|mission|quest|mail|gift|market/i.test(s) ? -6 : 0) + (/player|hero|character|avatar/i.test(s) ? 2 : 0);
const nameScore = n => NOT_NAME.test(n) ? 0 : /^(item)?name$/i.test(n) ? 3 : /^(display|ui|localized|title)name$/i.test(n) ? 2 : /name$/i.test(n) ? 1 : 0;
function managedDir(install) {
  try { for (const e of fs.readdirSync(install, { withFileTypes: true })) if (e.isDirectory() && /_Data$/i.test(e.name)) { const m = path.join(install, e.name, 'Managed', 'Assembly-CSharp.dll'); if (fs.existsSync(m)) return m; } } catch {}
  return null;
}
function find(install) {
  if (!META) return { ok: false, reason: 'The game code reader is not part of this install.' };
  const file = managedDir(install); if (!file) return { ok: false, reason: 'Only Unity games with readable game code (Mono) are supported for now.' };
  return findIn(file);
}
// file = Assembly-CSharp.dll: the game's own (Mono) or the stand-in Il2CppDumper writes for IL2CPP games (same names and signatures)
function findIn(file) {
  if (!META) return { ok: false, reason: 'The game code reader is not part of this install.' };
  let a; try { a = typeof file === 'string' ? META.readAssembly(fs.readFileSync(file)) : file; } catch (e) { return { ok: false, reason: 'The game code could not be read: ' + e.message }; }
  // 0.10.635 generic rules (no per-game data):
  //   item list: a list/array of item objects somewhere under a singleton (a class with a static field of its own type),
  //              reached through up to two object fields; each item has a name (text field, or a name function) and an id
  //              (number field, getId(), or a text id field);
  //   give:      an add/give item function under any singleton (same reach), inputs: the id (number or text, matching
  //              the list), an amount, and true/false switches only;
  //   count:     a function on the giving object, or one field below it, taking the id (and switches) and returning a number.
  // 0.10.702: C# property storage "<GadgetDirector>k__BackingField" is reached by its property name (the helper falls back to get_X)
  const bf = n => { const k = /^<([A-Za-z_][A-Za-z0-9_]{0,60})>k__BackingField$/.exec(String(n || '')); return k ? k[1] : n; };
  const byDef = new Map(a.types.map(x => [x.index, x])), byName = new Map(a.types.map(x => [(x.namespace || '') + '.' + x.name, x]));
  const isEnum = p => p && p.kind === 'valuetype' && /^Enum$/.test((byName.get((p.namespace || '') + '.' + p.name)?.extends?.name) || '');
  const chainOf = x => { const out = []; for (let c = x, i = 0; c && i < 12; c = c.extends && byDef.get(c.extends.def), i++) out.push(c); return out; };
  const fieldsOf = x => chainOf(x).flatMap(c => c.fields || []), methodsOf = x => chainOf(x).flatMap(c => c.methods || []);
  const classOf = ty => ty && ty.kind === 'class' && ty.def ? byDef.get(ty.def) : null;
  const inner = ty => ty && (ty.kind === 'array' ? ty.of : ty.kind === 'generic' && /^List\`1$/.test(ty.base?.name || '') ? (ty.args || [])[0] : null);
  const wrapped = ty => { if (!ty || ty.kind !== 'generic' || /^(List|Dictionary|HashSet|Queue|Stack)\`/.test(ty.base?.name || '') || (ty.args || []).length !== 1) return null; const w = ty.base?.def && byDef.get(ty.base.def); if (!w) return null; for (const x of fieldsOf(w)) { if (x.static || !ID.test(x.name)) continue; const t2 = x.type; const el = t2 && (t2.kind === 'array' ? t2.of : t2.kind === 'generic' && /^List\`1$/.test(t2.base?.name || '') ? (t2.args || [])[0] : null); if (el && el.kind === 'genericparam') return { of: ty.args[0], sub: x.name }; } return null; };
  // every object reachable from a singleton: [type, holder class, chain of names starting with the static field]
  const nodes = [];
  for (const h of a.types) {
    if (!ID.test(h.name)) continue;
    let self = (h.fields || []).find(x => x.static && !x.literal && x.type?.kind === 'class' && x.type.def === h.index && ID.test(bf(x.name)));
    // 0.10.638 generic singleton base classes (Module<T>, Singleton<T>...): the static field of type T lives in the base
    if (!self) for (let ext = h.extends, i = 0; ext && i < 6 && !self; i++) { const base = ext.def && byDef.get(ext.def); if (!base) break; if (ext.generic && (ext.args || []).some(g => g.def === h.index || g.kind === 'genericparam')) self = (base.fields || []).find(x => x.static && !x.literal && x.type?.kind === 'genericparam' && ID.test(bf(x.name))); ext = base.extends; }
    // 0.10.702 a static getter only (IL2CPP dumps of SRSingleton<T>: static T get_Instance(), no visible field)
    if (!self) { const own = (h.methods || []).find(m => m.static && !m.params && /^get_[A-Za-z_][A-Za-z0-9_]{0,40}$/.test(m.name) && m.returns?.kind === 'class' && m.returns.def === h.index); if (own) self = { name: own.name.slice(4) }; }
    if (!self) for (let ext = h.extends, i = 0; ext && i < 6 && !self; i++) { const base = ext.def && byDef.get(ext.def); if (!base) break; if (ext.generic && (ext.args || []).some(g => g.def === h.index)) { const g = (base.methods || []).find(m => m.static && !m.params && /^get_(Instance|Singleton|Current|Main|Self)$/i.test(m.name) && m.returns?.kind === 'genericparam'); if (g) self = { name: g.name.slice(4) }; } ext = base.extends; }
    if (!self) continue; self = { ...self, name: bf(self.name) };
    const walk = (ty, chain, depth) => { nodes.push({ type: ty, holder: h, chain }); if (depth >= 2 || nodes.length > 60000) return;
      const seenStep = new Set();
      for (const x of fieldsOf(ty)) { const xn = bf(x.name); if (x.static || x.literal || !ID.test(xn)) continue; const c = classOf(x.type); if (!c || c === ty || /^(String|Object)$/.test(c.name) || !(c.fields || []).length && !(c.methods || []).length) continue; seenStep.add(xn.toLowerCase()); walk(c, chain.concat(xn), depth + 1); }
      for (const m of methodsOf(ty)) { if (m.static || m.params || !/^get_[A-Za-z_][A-Za-z0-9_]{0,60}$/.test(m.name)) continue; const nm = m.name.slice(4); if (seenStep.has(nm.toLowerCase())) continue; const c = classOf(m.returns); if (!c || c === ty || /^(String|Object)$/.test(c.name)) continue; if (!/bag|inventor|backpack|storage|item|player|wallet|pocket/i.test(nm + ' ' + c.name)) continue; seenStep.add(nm.toLowerCase()); walk(c, chain.concat(nm), depth + 1); } };
    walk(h, [self.name], 0);
  }
  const outerOf = x => x.declaringType ? a.types.find(o => o.name === x.declaringType && !o.declaringType) : null;
  const clsName = x => { const o = outerOf(x); return o ? [o.namespace || '', o.name + '/' + x.name] : [x.namespace || '', x.name]; };
  const specOf = (n, member) => [...clsName(n.holder), n.chain.join('.'), member];
  // item lists
  const lists = [];
  for (const n of nodes) for (const lf of fieldsOf(n.type)) {
    if (lf.static || !ID.test(lf.name)) continue; const wr = !inner(lf.type) && wrapped(lf.type); const item = classOf(wr ? wr.of : inner(lf.type)); if (!item || !/item/i.test(item.name + ' ' + lf.name)) continue; const listPath = wr ? lf.name + '.' + wr.sub : lf.name;
    const fs2 = fieldsOf(item).filter(x => !x.static && ID.test(x.name)), ms2 = methodsOf(item).filter(m => !m.static && ID.test(m.name));
    const nf = fs2.filter(x => x.type?.kind === 'string' && nameScore(x.name) > 0).sort((x, y) => nameScore(y.name) - nameScore(x.name))[0];
    const nm = !nf && ms2.find(m => m.returns?.kind === 'string' && /^get_?(item_?)?(display_?)?name$|^getitemname$|^getname$/i.test(m.name) && (m.params === 0 || (m.params === 1 && (m.paramTypes || [])[0]?.kind === 'bool')));
    const idInt = fs2.find(x => x.type?.kind === 'int' && /^(item)?_?id$/i.test(x.name));
    const idGet = !idInt && ms2.find(m => m.params === 0 && m.returns?.kind === 'int' && /^get_?(item)?id$/i.test(m.name));
    const idText = !idInt && !idGet && fs2.find(x => x.type?.kind === 'string' && /^(item_?)?id$|^key$/i.test(x.name));
    const hm = !nf && !nm && (idInt || idGet) && methodsOf(n.type).find(m => !m.static && ID.test(m.name) && m.returns?.kind === 'string' && m.params === 1 && (m.paramTypes || [])[0]?.kind === 'int' && /^get_?(item_?)?(display_?)?name$/i.test(m.name));
    const name = nf ? nf.name : nm ? nm.name + (nm.params ? '(1)' : '()') : hm ? '@' + hm.name : idText ? idText.name : null; if (!name) continue;
    lists.push({ n, lf, path: listPath, item, name, id: idInt ? idInt.name : idGet ? idGet.name + '()' : idText ? idText.name : '', text: !!idText,
      score: (/item/i.test(lf.name) ? 2 : 0) + (/all|data|database|definition|list/i.test(lf.name + item.name) ? 1 : 0) + (/prototype|proto|config|conf|definition|def$|template|base|info$/i.test(item.name) ? 2 : 0) - (/scene|world|instance|drop|temp|cache|box|rank|bar|slot|equip/i.test(lf.name + ' ' + item.name) ? 3 : 0) - n.chain.length * 0.3 + (nf || nm || hm ? 1 : 0) + (hm ? 3 : 0) });
  }
  // give functions
  const gives = [];
  for (const n of nodes) for (const m of methodsOf(n.type)) {
    if (m.static || !ID.test(m.name) || !/(add|give|spawn|grant).*item|^additem|^giveitem|addtoinventory|^add_?to_?inv/i.test(m.name) || /^can|remove|try_?remove/i.test(m.name)) continue;
    const pt = m.paramTypes || [], pn = m.paramNames || []; if (pt.length < 2 || pt.length > 6 || pt.some(p => !['int', 'bool', 'string'].includes(p.kind) && !isEnum(p))) continue;
    let spec = '', idKind = '', hasN = false;
    for (let i = 0; i < pt.length; i++) { const nm = String(pn[i] || ''), k = pt[i].kind;
      if (isEnum(pt[i])) spec += 'z';
      else if (k === 'bool') spec += /notif|show|popup|message|sound|announce|display|tip/i.test(nm) ? 't' : 'f';
      else if (!idKind && (k === 'string' ? /id|item|name|key/i.test(nm) : /id|no$|num$|item|index/i.test(nm) && !/amount|count|stack|qty|quantity|value/i.test(nm))) { spec += k === 'string' ? 's' : 'i'; idKind = k; }
      else if (!hasN && k === 'int' && /amount|count|stack|qty|quantity|num|value|n$/i.test(nm)) { spec += 'n'; hasN = true; }
      else if (k === 'string') { spec = ''; break; } else spec += 'z'; }
    if (!spec || !idKind || !hasN) continue;
    /* 0.10.639 never into a random manager (a fish farm, a shop): only the player's own inventory, bag or character */if (!PLAYERISH.test(n.chain.join('.') + ' ' + n.type.name + ' ' + n.holder.name)) continue;
    gives.push({ n, m, spec, idKind, score: bagScore(n.holder.name + '.' + n.chain.join('.') + ' ' + n.type.name) + (/inventory|player|bag|backpack/i.test(n.chain.join('.') + ' ' + n.type.name + ' ' + n.holder.name) ? 4 : 0) + (/^add.*inventory|additemtoinventory|giveitem|addtoinventory/i.test(m.name) ? 3 : 0) + (m.returns?.kind === 'bool' ? 1 : 0) - pt.length * 0.1 - n.chain.length * 0.2 });
  }
  // 0.10.639 two-step giving: Add(itemObject, switches) on a bag-like object + the game's factory Create*(id, count, ...) -> that object
  {
    const factories = [];
    for (const n of nodes) for (const m of methodsOf(n.type)) { if (m.static || !ID.test(m.name) || !/^(create|make|new|generate)/i.test(m.name)) continue; const out = classOf(m.returns); if (!out || !/item/i.test(out.name)) continue;
      const pt = m.paramTypes || [], pn = m.paramNames || []; if (pt.length < 2 || pt.length > 5) continue; let spec = '', id = false, cnt = false, ok = true;
      for (let i = 0; i < pt.length; i++) { const k = pt[i].kind, nm = String(pn[i] || ''); if (isEnum(pt[i])) spec += 'z'; else if (k === 'bool') spec += 'f'; else if (k === 'int' && !id && /id/i.test(nm)) { spec += 'i'; id = true; } else if (k === 'int' && !cnt && /count|amount|num|qty|stack/i.test(nm)) { spec += 'n'; cnt = true; } else { ok = false; break; } }
      if (ok && id && cnt) factories.push({ n, m, out, spec, score: (/default/i.test(m.name) ? 2 : 0) - pt.length * 0.2 - n.chain.length * 0.2 }); }
    factories.sort((x, y) => y.score - x.score);
    for (const f of factories) for (const n of nodes) for (const m of methodsOf(n.type)) { if (m.static || !ID.test(m.name) || !/^add$|^additem$|^addtobag$|^add_?item_?to_?(bag|inventory)$/i.test(m.name)) continue; const pt = m.paramTypes || [], pn = m.paramNames || []; if (!pt.length || pt.length > 4 || !(pt[0] && pt[0].kind === 'class' && byName.get((pt[0].namespace || '') + '.' + pt[0].name) === f.out) || pt.slice(1).some(p => p.kind !== 'bool')) continue;
      if (!/bag|inventor|backpack|pocket/i.test(n.chain.join('.') + ' ' + n.type.name)) continue; const spec = 'o' + pt.slice(1).map((p, i) => /tip|notif|show|popup|message/i.test(String(pn[i + 1] || '')) ? 't' : 'f').join('');
      gives.push({ n, m, spec, idKind: 'int', make: specOf(f.n, f.m.name).concat([f.spec]).join('|'), score: 6 + bagScore(n.holder.name + '.' + n.chain.join('.') + ' ' + n.type.name) - n.chain.length * 0.2 + f.score }); }
  }
  // counting: on the giving object or one field below it
  const countFor = g => { const want = g.idKind; let best = null;
    const look = (ty, chain) => { for (const m of methodsOf(ty)) { const pt = m.paramTypes || []; if (m.static || !ID.test(m.name) || m.returns?.kind !== 'int' || !pt.length || pt.length > 3 || pt[0].kind !== want || pt.slice(1).some(p => p.kind !== 'bool')) continue;
      if (!/(amount|count|howmany|number|total).*item|item.*(amount|count)|getamountof|countof|gettotalcount|getitemscount|^count$|^getcount$/i.test(m.name)) continue;
      const s = (/total|all/i.test(m.name) ? 2 : 0) - chain.length; if (!best || s > best.s) best = { s, spec: [g.n.holder.namespace || '', g.n.holder.name, chain.join('.'), m.name, (want === 'string' ? 's' : 'i') + pt.slice(1).map(() => 'f').join('')].join('|') }; } };
    look(g.n.type, g.n.chain); for (const x of fieldsOf(g.n.type)) { const c = classOf(x.type); if (!x.static && c && ID.test(x.name)) look(c, g.n.chain.concat(x.name)); }
    return best && best.spec; };
  // a static Class.Method(text) -> Sprite named like GetSprite / GetIcon: turns a picture name into the picture
  let spriteByName = null; for (const x of a.types) { if (spriteByName || !ID.test(x.name)) continue; const m = (x.methods || []).find(m => m.static && ID.test(m.name) && /^(get|load|find)_?(sprite|icon)$/i.test(m.name) && m.returns?.kind === 'class' && m.returns.name === 'Sprite' && (m.paramTypes || []).length >= 1 && m.paramTypes.length <= 4 && m.paramTypes[0].kind === 'string' && m.paramTypes.slice(1).every(p => p.kind === 'bool' || p.kind === 'string')); if (m) spriteByName = { ns: x.namespace || '', cls: x.name, method: m.name, letters: 's' + m.paramTypes.slice(1).map(p => p.kind === 'bool' ? 'f' : 'z').join('') }; }
  const cands = [];
  for (const L of lists) for (const g of gives) {
    if ((g.idKind === 'string') !== L.text) continue;
    if (g.idKind === 'int' && !L.id) continue;
    const count = countFor(g);
    const spr = fieldsOf(L.item).filter(x => !x.static && x.type?.kind === 'class' && x.type.name === 'Sprite' && ID.test(x.name)).sort((x, y) => (/icon|sprite/i.test(y.name) ? 1 : 0) - (/icon|sprite/i.test(x.name) ? 1 : 0))[0];
    const loader = spriteByName || RESOURCES;
    const byName = !spr && (() => { const im = methodsOf(L.item).find(m => !m.static && m.params === 0 && m.returns?.kind === 'string' && /^get_?icon(_?(name|path))?$/i.test(m.name)); const iff = !im && fieldsOf(L.item).find(x => !x.static && x.type?.kind === 'string' && /^(item_?)?icon(_?(name|path))?$/i.test(x.name)); if (!spriteByName && !((iff && /path/i.test(iff.name)) || (im && /path/i.test(im.name)))) return null; return im ? im.name + '()' : iff ? iff.name : null; })();
    const items = specOf(L.n, L.path).concat([L.name, L.id]).join('|');
    if (items.length > 290) continue;
    cands.push({ holder: L.n.holder.name, item: L.item.name, items, give: specOf(g.n, g.m.name).concat([g.spec]).join('|') + (g.make ? '|' + g.make : ''), count, icon: spr ? specOf(L.n, L.path).concat([spr.name]).join('|') : byName ? specOf(L.n, L.path).concat([byName, loader.ns, loader.cls, loader.method, loader.letters]).join('|') : null, giveMethod: g.m.name, textIds: L.text, score: g.score + L.score + (count ? 2 : 0) + (L.n.holder === g.n.holder && L.n.chain.join() === g.n.chain.join() ? 2 : 0) });
  }
  // 0.10.702 object giving (Slime Rancher 2: GadgetDirector.AddItem(IdentifiableType id, int count)): the give function takes the
  // item object itself, and the same object holds the list of the items it takes (directly, or in a group object one field down:
  // _refineryTypeGroup._memberTypes). The helper passes the list entry at the chosen position (letter e, list path after the spec).
  {
    const unityObj = c => chainOf(c).some(k => /^(ScriptableObject|MonoBehaviour|Object)$/.test(k.extends?.name || ''));
    const listsOf = ty => { const out = []; for (const lf of fieldsOf(ty)) { const ln = bf(lf.name); if (lf.static || !ID.test(ln)) continue; const el = inner(lf.type); if (el) { out.push({ path: ln, of: el }); continue; }
      const g = classOf(lf.type); if (!g) continue;
      // 0.10.702 groups of groups (Slime Rancher 2: a group lists items and more groups): ">groups" makes the helper read those too
      const sub = fieldsOf(g).find(gf => !gf.static && ID.test(bf(gf.name)) && clsOfRef(inner(gf.type)) === g); const more = sub ? '>' + bf(sub.name) : '';
      for (const gf of fieldsOf(g)) { const gn = bf(gf.name); if (gf.static || !ID.test(gn) || gf === sub) continue; const e2 = inner(gf.type); if (e2) out.push({ path: ln + '.' + gn + more, of: e2 }); } } return out; };
    const clsOfRef = p => p && p.kind === 'class' ? (classOf(p) || byName.get((p.namespace || '') + '.' + p.name)) : null;
    for (const n of nodes) {
      const where = n.chain.join('.') + ' ' + n.type.name; if (NOT_BAG.test(where) || /shop|market|vendor|trade|mail|quest|mission/i.test(where)) continue; let ls = null;
      for (const m of methodsOf(n.type)) {
        if (m.static || !ID.test(m.name) || !/(add|give|grant).*item|^additem$|^giveitem$|addtoinventory/i.test(m.name) || /^can|remove/i.test(m.name)) continue;
        const pt = m.paramTypes || [], pn = m.paramNames || []; if (pt.length < 2 || pt.length > 4) continue; const C = clsOfRef(pt[0]);
        if (!C || pt[1].kind !== 'int' || !/amount|count|num|qty|quantity|stack/i.test(String(pn[1] || '')) || pt.slice(2).some(p => p.kind !== 'bool')) continue;
        ls = ls || listsOf(n.type); const L = ls.find(l => clsOfRef(l.of) === C) || null; if (!L) continue;
        const nf = fieldsOf(C).filter(x => !x.static && ID.test(x.name) && x.type?.kind === 'string' && nameScore(x.name) > 0).sort((x, y) => nameScore(y.name) - nameScore(x.name))[0];
        const name = nf ? nf.name : unityObj(C) ? 'get_name()' : null; if (!name) continue;
        const letters = 'en' + pt.slice(2).map((p, i) => /notif|show|popup|message/i.test(String(pn[i + 2] || '')) ? 't' : 'f').join('');
        const cm = methodsOf(n.type).filter(c => !c.static && ID.test(c.name) && c.returns?.kind === 'int' && (c.paramTypes || []).length === 1 && clsOfRef(c.paramTypes[0]) === C && /(count|amount)/i.test(c.name) && !/limit|max|capacity|space|free|room/i.test(c.name))
          .sort((x, y) => (/^get_?(item)?(count|amount)$/i.test(y.name) ? 2 : 0) - (/^get_?(item)?(count|amount)$/i.test(x.name) ? 2 : 0))[0];
        const spr = fieldsOf(C).filter(x => !x.static && x.type?.kind === 'class' && x.type.name === 'Sprite' && ID.test(x.name)).sort((x, y) => (/^_?icon$/i.test(y.name) ? 2 : /icon|sprite/i.test(y.name) ? 1 : 0) - (/^_?icon$/i.test(x.name) ? 2 : /icon|sprite/i.test(x.name) ? 1 : 0))[0];
        const items = specOf(n, L.path).concat([name, '']).join('|'), give = specOf(n, m.name).concat([letters, L.path]).join('|');
        if (items.length > 290 || give.length > 290) continue;
        cands.push({ holder: n.holder.name, item: C.name, items, give, count: cm ? specOf(n, cm.name).concat(['e', L.path]).join('|') : null, icon: spr ? specOf(n, L.path).concat([spr.name]).join('|') : null, giveMethod: m.name, textIds: false, byObject: true,
          score: 4 + bagScore(n.holder.name + '.' + where) + (cm ? 2 : 0) - pt.length * 0.3 - n.chain.length * 0.2 + (/refiner|storage|inventor|bag/i.test(L.path + ' ' + n.type.name) ? 1 : 0) });
      }
    }
  }
  if (!cands.length) return { ok: false, reason: 'CheeseDigg could not find this game’s item list and a function that gives items.' };
  cands.sort((x, y) => y.score - x.score);
  const { score, ...best } = cands[0];
  return { ok: true, ...best, others: cands.length - 1 };
}
// 0.10.634: every game code file (games often split their code), and IL2CPP games through Il2CppDumper, if installed.
// The stand-in files Il2CppDumper writes have the same class/field/method names and signatures, which is all this needs.
// They are kept once per game version in cacheDir (about 10 s to make), so later visits are instant.
function dataDir(install) { try { for (const e of fs.readdirSync(install, { withFileTypes: true })) if (e.isDirectory() && /_Data$/i.test(e.name)) return path.join(install, e.name); } catch {} return null; }
function dumperExe() { const exe = path.join(__dirname, '../trainer-runtime/tools/Il2CppDumper/Il2CppDumper.exe').replace('app.asar' + path.sep, 'app.asar.unpacked' + path.sep); return fs.existsSync(exe) ? exe : null; }
function fromFiles(primary) {
  const UA = require(READERS + 'unity-assemblies.cjs');
  let merged; try { merged = UA.mergeAssemblies(UA.loadAssemblies(primary)); } catch { return findIn(primary); }
  return findIn(merged);
}
async function findGame(install, { cacheDir } = {}) {
  if (!META) return { ok: false, reason: 'The game code reader is not part of this install.' };
  const mono = managedDir(install); if (mono) return fromFiles(mono);
  const data = dataDir(install), asm = path.join(install, 'GameAssembly.dll'), meta = data && path.join(data, 'il2cpp_data', 'Metadata', 'global-metadata.dat');
  if (!data || !fs.existsSync(asm) || !meta || !fs.existsSync(meta)) return { ok: false, reason: 'Giving items works in Unity games for now.' };
  if (!cacheDir) return { ok: false, reason: 'This game needs its code read first.' };
  const st = fs.statSync(asm), sm = fs.statSync(meta), key = require('node:crypto').createHash('sha256').update([st.size, st.mtimeMs, sm.size, sm.mtimeMs].join('|')).digest('hex').slice(0, 16);
  const dir = path.join(cacheDir, key), primary = path.join(dir, 'Assembly-CSharp.dll');
  if (!fs.existsSync(primary)) {
    const exe = dumperExe(); if (!exe) return { ok: false, reason: 'Il2CppDumper is not installed (optional, see docs/BUILDING.md).' };
    let d; try { d = await require(READERS + 'dumper-runner.cjs').runDumper(exe, asm, meta); } catch (e) { return { ok: false, reason: 'The game code could not be read: ' + e.message }; }
    try {
      const src = path.dirname(d.dll), tmp = dir + '.tmp'; fs.rmSync(tmp, { recursive: true, force: true }); fs.mkdirSync(tmp, { recursive: true });
      for (const n of fs.readdirSync(src)) if (/\.dll$/i.test(n)) fs.copyFileSync(path.join(src, n), path.join(tmp, n));
      fs.rmSync(dir, { recursive: true, force: true }); fs.renameSync(tmp, dir);
      // keep only this version's copy
      for (const old of fs.readdirSync(cacheDir)) if (old !== key) fs.rmSync(path.join(cacheDir, old), { recursive: true, force: true });
    } catch (e) { return { ok: false, reason: 'The game code could not be saved: ' + e.message }; }
    finally { try { fs.rmSync(d.out, { recursive: true, force: true }); } catch {} }
  }
  return fromFiles(primary);
}
module.exports = { find, findIn, findGame, managedDir };
