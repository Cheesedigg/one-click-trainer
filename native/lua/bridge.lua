-- CheeseDigg Lua bridge. Runs inside the game's own Lua (LuaJIT / Lua 5.1-5.4), on the game's main thread.
-- Offline / single-player use only. Fixed commands only: nothing received from outside is ever run as code.
-- Values are addressed by paths from the global table: _G.name.name[3]["odd key"]
--   ping                      -> OK CheeseDigg-Lua <protocol> <lua version> <pid>
--   scan                      -> "<path>\t<number>\t<depth>" for every number found in the game's tables (bounded walk)
--   read <path>...            -> "<path>\t<number>" or "<path>\t-"
--   write <path> <number>     -> OK | ERR ...   (only changes values that already exist and are numbers)
--   hold <path> <number>      -> write now and keep it there on every game frame for 5 s (renew to keep it)
--   unhold <path>... | unholdall | holds
--   speed [factor]            -> LÖVE games: love.update gets dt x factor (0.1..10, 1 = normal), lasts 5 s unless renewed
--   pause [on|off]            -> LÖVE games: love.update gets dt 0 (game frozen) for 5 s unless renewed; "pause" = state
-- A path may contain one [*] step = every entry of that table (a group: all enemies' gold, all towers' range...).
-- read gives the first entry's value; hold sets every entry and remembers each one's own value; unhold / expiry puts
-- every original back. write refuses groups.
local PID = ...
local G = (getfenv and getfenv(0)) or _G
local type, next, rawget, rawset, pairs, tostring, tonumber, pcall = type, next, rawget, rawset, pairs, tostring, tonumber, pcall
local sfmt, sfind, ssub, gmatch, concat, floor = string.format, string.find, string.sub, string.gmatch, table.concat, math.floor
local PROTOCOL = 1
local IDENT = "^[%a_][%w_]*$"
local HOLD_MS, MAX_HOLDS = 5000, 64
local B = {}
local WILD = {}

local function num(v) return sfmt("%.17g", v) end
local function seg(k)
  local tk = type(k)
  if tk == "string" then
    if sfind(k, IDENT) then return "." .. k end
    if #k <= 60 and not sfind(k, '[%c%s"\\%]%[]') then return '["' .. k .. '"]' end
  elseif tk == "number" and k == floor(k) and k >= -1e9 and k <= 1e9 then
    return sfmt("[%d]", k)
  end
end
local function parse(p)
  if type(p) ~= "string" or #p > 400 or ssub(p, 1, 2) ~= "_G" then return nil end
  local keys, i, n, wild = {}, 3, #p, false
  while i <= n do
    local c = ssub(p, i, i)
    if c == "." then
      local s, e = sfind(p, "^[%a_][%w_]*", i + 1); if not s then return nil end
      keys[#keys + 1] = ssub(p, s, e); i = e + 1
    elseif ssub(p, i, i + 2) == "[*]" then
      if wild then return nil end
      wild = true; keys[#keys + 1] = WILD; i = i + 3
    elseif c == "[" then
      local s, e, q = sfind(p, '^%["([^"%]%[]*)"%]', i)
      if s then keys[#keys + 1] = q; i = e + 1
      else
        local s2, e2, d = sfind(p, "^%[(%-?%d+)%]", i); if not s2 then return nil end
        keys[#keys + 1] = tonumber(d); i = e2 + 1
      end
    else return nil end
    if #keys > 24 then return nil end
  end
  if #keys == 0 or keys[#keys] == WILD then return nil end
  return keys, wild
end
local function resolve(p)
  local keys, wild = parse(p); if not keys or wild then return nil end
  local t = G
  for j = 1, #keys - 1 do t = rawget(t, keys[j]); if type(t) ~= "table" then return nil end end
  return t, keys[#keys]
end
local function getnum(p)
  local t, k = resolve(p); if not t then return nil end
  local v = rawget(t, k)
  if type(v) == "number" and v == v then return v, t, k end
end

-- Group paths: calls fn(t, k, v) for every number the path matches (at most 2000)
local function each(p, fn)
  local keys = parse(p); if not keys then return 0 end
  local n, last = 0, #keys
  local function walk(t, j)
    local k = keys[j]
    if j == last then local v = rawget(t, k); if type(v) == "number" and v == v then n = n + 1; fn(t, k, v) end return end
    if k == WILD then
      local kk, vv = next(t)
      while kk ~= nil and n < 2000 do if type(vv) == "table" then walk(vv, j + 1) end; kk, vv = next(t, kk) end
    else local child = rawget(t, k); if type(child) == "table" then walk(child, j + 1) end end
  end
  walk(G, 1)
  return n
end
local function isGroup(p) return sfind(p, "[*]", 1, true) ~= nil end
local function first(p) local r; each(p, function(_, _, v) if r == nil then r = v end end); return r end
local function value(p) if isGroup(p) then return first(p) end; return (getnum(p)) end

-- Bounded breadth-first walk over the game's tables, from the global table (package.loaded is reached through it).
-- Standard libraries are skipped; numbers are reported with the shortest path found.
local STD = { "string", "table", "math", "io", "os", "coroutine", "debug", "bit", "bit32", "jit", "ffi", "utf8" }
local function scan()
  local out, nout, MAXOUT = {}, 0, 40000
  local seen = { [G] = true }
  for _, name in pairs(STD) do local v = rawget(G, name); if type(v) == "table" then seen[v] = true end end
  local qT, qP, qD = { G }, { "_G" }, { 0 }
  local head, tail, visited, budget = 1, 1, 0, 1500000 -- tables / total fields looked at
  while head <= tail and visited < 40000 and nout < MAXOUT and budget > 0 do
    local t, p, d = qT[head], qP[head], qD[head]
    qT[head], qP[head], qD[head] = nil, nil, nil
    head, visited = head + 1, visited + 1
    -- big arrays (grids, lists of thousands of things) are skipped: iteration starts after the array part
    local len, start = (rawlen and rawlen(t)) or #t, nil
    if len > 16 and rawget(t, len) ~= nil then start = len end
    local cnt, k, v = 0, next(t, start)
    local cap = d == 0 and 30000 or 4000
    while k ~= nil and cnt < cap and budget > 0 do
      cnt, budget = cnt + 1, budget - 1
      local tv = type(v)
      if tv == "number" then
        if type(k) == "string" and sfind(k, IDENT) and v == v and v > -1e15 and v < 1e15 then
          nout = nout + 1; out[nout] = p .. "." .. k .. "\t" .. num(v) .. "\t" .. d
          if nout >= MAXOUT then break end
        end
      elseif tv == "table" and d < 7 and not seen[v] then
        local s = seg(k)
        if s and (type(k) ~= "number" or (k >= 1 and k <= 16)) and #p + #s <= 300 then
          seen[v] = true; tail = tail + 1; qT[tail], qP[tail], qD[tail] = v, p .. s, d + 1
        end
      end
      k, v = next(t, k)
    end
  end
  out[nout + 1] = "#tables\t" .. visited .. "\t" .. (tail - head + 1) .. "\t" .. budget
  return concat(out, "\n") .. "\n"
end

-- Holds: re-applied by tick() on every game frame
local holds, nholds = {}, 0
local function setnum(t, k, v) rawset(t, k, v) end
-- a group hold: every matching entry gets the value; each entry's own value is remembered the first time it is touched
local function applyGroup(p, h)
  return each(p, function(t, k, v)
    local o = h.orig[t]; if not o then o = {}; h.orig[t] = o end
    if o[k] == nil then o[k] = v end
    h.frames = h.frames + 1
    if v ~= h.value then setnum(t, k, h.value) end
  end)
end
local function restoreGroup(h)
  for t, o in pairs(h.orig) do for k, v in pairs(o) do if type(rawget(t, k)) == "number" then setnum(t, k, v) end end end
  h.orig = {}
end
local function dropHold(p) local h = holds[p]; if h then if h.group then restoreGroup(h) end; holds[p] = nil; nholds = nholds - 1 end end

-- Game Speed for LÖVE games: wraps love.update so the game's update gets dt x factor. If the game installs a new
-- love.update (another screen), it is wrapped again. Restoring puts the game's own function back.
local speed = { f = 1, untilMs = 0, pausedUntil = 0, paused = false, wrap = nil, orig = nil }
local function love() local l = rawget(G, "love"); if type(l) == "table" then return l end end
local function unwrap()
  local l = love()
  if l and speed.wrap and rawget(l, "update") == speed.wrap then rawset(l, "update", speed.orig) end
  speed.wrap, speed.orig, speed.f, speed.untilMs, speed.pausedUntil, speed.paused = nil, nil, 1, 0, 0, false
end
local function ensureWrap()
  local l = love(); if not l then return false end
  local u = rawget(l, "update"); if type(u) ~= "function" then return false end
  if u ~= speed.wrap then
    speed.orig = u
    local w; w = function(dt, ...) local o = speed.orig; if type(dt) == "number" then dt = speed.paused and 0 or dt * speed.f end; return o(dt, ...) end
    speed.wrap = w; rawset(l, "update", w)
  end
  return true
end

function B.tick(now)
  if nholds > 0 then
    for p, h in pairs(holds) do
      if now > h.untilMs then dropHold(p)
      elseif h.group then applyGroup(p, h)
      else
        local v, t, k = getnum(p)
        if v then
          h.frames = h.frames + 1
          if v ~= h.value then h.fights = h.fights + 1; h.seen = v; setnum(t, k, h.value) end
        end
      end
    end
  end
  if speed.wrap then
    speed.paused = now <= speed.pausedUntil
    if now > speed.untilMs then speed.f = 1 end
    if not speed.paused and now > speed.untilMs then unwrap() else ensureWrap() end
  end
  return nholds > 0 or speed.wrap ~= nil
end

local function words(s) local w = {}; for x in gmatch(s, "%S+") do w[#w + 1] = x end; return w end
function B.handle(line, now)
  local w = words(line or "")
  local cmd = w[1]
  if cmd == "ping" then
    local v = (rawget(G, "jit") and type(rawget(G, "jit")) == "table" and rawget(rawget(G, "jit"), "version")) or _VERSION or "Lua"
    return "OK CheeseDigg-Lua " .. PROTOCOL .. " " .. tostring(v):gsub("%s", "_") .. " " .. tostring(PID) .. (love() and " love" or "") .. "\n"
  elseif cmd == "scan" then return scan()
  elseif cmd == "keys" then -- keys <path or _G>: the fields of one table and their types (read only, at most 400)
    local t = G
    if w[2] and w[2] ~= "_G" then local p, k = resolve(w[2]); t = p and rawget(p, k) end
    if type(t) ~= "table" then return "ERR missing\n" end
    local o, n, k, v = {}, 0, next(t)
    while k ~= nil and n < 400 do
      n = n + 1; local s = seg(k) or ("<" .. type(k) .. ">")
      o[n] = s .. "\t" .. type(v) .. (type(v) == "number" and ("\t" .. num(v)) or (type(v) == "string" and ("\t" .. ssub(v, 1, 40):gsub("%c", " ")) or ""))
      k, v = next(t, k)
    end
    return concat(o, "\n") .. "\n"
  elseif cmd == "read" then
    local o = {}
    for i = 2, math.min(#w, 129) do local v = value(w[i]); o[#o + 1] = w[i] .. "\t" .. (v and num(v) or "-") end
    return concat(o, "\n") .. "\n"
  elseif (cmd == "write" or cmd == "hold") and isGroup(w[2] or "") then
    local p, val = w[2], tonumber(w[3])
    if cmd == "write" then return "ERR group\n" end
    if not val or val ~= val or val == math.huge or val == -math.huge then return "ERR value\n" end
    local h = holds[p]
    if not h then
      if nholds >= MAX_HOLDS then return "ERR too many\n" end
      h = { value = val, untilMs = now + HOLD_MS, frames = 0, fights = 0, seen = first(p) or 0, group = true, orig = {} }
      if applyGroup(p, h) == 0 then return "ERR missing\n" end
      holds[p] = h; nholds = nholds + 1
    else h.value = val; h.untilMs = now + HOLD_MS; applyGroup(p, h) end
    return "OK\n"
  elseif cmd == "write" or cmd == "hold" then
    local p, val = w[2], tonumber(w[3])
    local v, t, k = getnum(p or "")
    if not v then return "ERR missing\n" end
    if not val or val ~= val or val == math.huge or val == -math.huge then return "ERR value\n" end
    if cmd == "hold" and not holds[p] and nholds >= MAX_HOLDS then return "ERR too many\n" end
    setnum(t, k, val)
    if cmd == "hold" then
      local h = holds[p]
      if h then h.value = val; h.untilMs = now + HOLD_MS
      else holds[p] = { value = val, untilMs = now + HOLD_MS, frames = 0, fights = 0, seen = v }; nholds = nholds + 1 end
    end
    return "OK\n"
  elseif cmd == "unhold" then
    for i = 2, #w do dropHold(w[i]) end
    return "OK\n"
  elseif cmd == "unholdall" then
    for p in pairs(holds) do dropHold(p) end
    holds, nholds = {}, 0; unwrap(); return "OK\n"
  elseif cmd == "holds" then
    local o = {}
    for p, h in pairs(holds) do o[#o + 1] = p .. "\t" .. h.frames .. "\t" .. h.fights .. "\t" .. num(h.seen); h.frames, h.fights = 0, 0 end
    return concat(o, "\n") .. "\n"
  elseif cmd == "speed" then
    if not love() or type(rawget(love(), "update")) ~= "function" then return "ERR no speed\n" end
    if not w[2] then return "speed\t" .. num(speed.f) .. "\n" end
    local f = tonumber(w[2])
    if not f or not (f >= 0.1 and f <= 10) then return "ERR value\n" end
    if math.abs(f - 1) < 1e-6 then if speed.paused then speed.f, speed.untilMs = 1, 0 else unwrap() end; return "OK\n" end
    speed.f = f; speed.untilMs = now + HOLD_MS
    if not ensureWrap() then return "ERR no speed\n" end
    return "OK\n"
  elseif cmd == "pause" then
    if not love() or type(rawget(love(), "update")) ~= "function" then return "ERR no pause\n" end
    if w[2] == "on" then
      speed.pausedUntil = now + HOLD_MS; speed.paused = true
      if not ensureWrap() then speed.pausedUntil, speed.paused = 0, false; return "ERR no pause\n" end
    elseif w[2] == "off" then
      speed.pausedUntil, speed.paused = 0, false
      if speed.wrap and now > speed.untilMs then unwrap() end
    elseif w[2] then return "ERR value\n" end
    return "pause\t" .. (speed.paused and "1" or "0") .. "\n"
  end
  return "ERR unknown command\n"
end

return B
