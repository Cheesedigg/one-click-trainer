# CheeseDigg bridge for RPG Maker XP / VX / VX Ace games (RGSS1/2/3: Ruby 1.8 and 1.9).
# Built into CheeseDiggRuby.dll and loaded once into the running game. It only runs these fixed commands; the text it
# receives is split into words and checked, never run as Ruby code. Paths look like  $game_party.@gold  or
# $game_actors.@data[1].@hp  (a $game_ global, then instance variables / list entries).
module CheeseDigg
  ROW_MAX = 6000
  OBJ_MAX = 4000
  @holds = {}
  @api = nil
  # answers go to the CheeseDigg bridge that loaded this helper last ($cheesedigg_dll names it)
  def self.reply(s)
    if @api.nil? || @api_dll != $cheesedigg_dll
      @api = Win32API.new($cheesedigg_dll, 'CD_Reply', 'p', 'v')
      @api_dll = $cheesedigg_dll
    end
    @api.call(s.to_s)
  end
  def self.ivars(o)
    o.instance_variables.map { |v| v.to_s }
  end
  # the object's real Ruby class: RPG Maker's Game_Actor#class returns the actor's job class instead
  KCLASS = Object.instance_method(:class)
  def self.rclass(o)
    KCLASS.bind(o).call
  end
  def self.walkable?(o)
    return true if o.is_a?(Array) || o.is_a?(Hash)
    n = rclass(o).name.to_s
    n[0, 5] == 'Game_'
  end
  def self.root(name)
    return nil unless name =~ /\A\$game_[a-z_]{1,40}\z/
    return nil unless global_variables.map { |g| g.to_s }.include?(name)
    eval(name)
  end
  def self.step(o, st)
    if st =~ /\A@[A-Za-z_][A-Za-z0-9_]{0,63}\z/
      return [false, nil] unless ivars(o).include?(st)
      [true, o.instance_variable_get(st)]
    elsif st =~ /\A\[(\d{1,5})\]\z/
      i = $1.to_i
      return [false, nil] unless o.is_a?(Array) && i < o.size
      [true, o[i]]
    else
      [false, nil]
    end
  end
  # -> [parent, last step, value] or nil
  def self.resolve(path)
    parts = path.split('.')
    return nil if parts.size < 2 || parts.size > 8
    o = root(parts.shift)
    return nil if o.nil?
    # "@data[1]" = the instance variable, then its list entry
    steps = []
    parts.each do |pt|
      return nil unless pt =~ /\A(@[A-Za-z_][A-Za-z0-9_]{0,63})((\[\d{1,5}\]){0,3})\z/
      steps << $1
      $2.scan(/\[\d{1,5}\]/) { |ix| steps << ix }
    end
    parts = steps
    parent = nil
    last = nil
    parts.each do |st|
      ok, v = step(o, st)
      return nil unless ok
      parent = o
      last = st
      o = v
    end
    [parent, last, o]
  end
  def self.kind(v)
    return 'n' if v.is_a?(Integer) || v.is_a?(Float)
    return 'b' if v == true || v == false
    nil
  end
  def self.show(v)
    return (v ? '1' : '0') if v == true || v == false
    v.is_a?(Float) ? ('%.6g' % v) : v.to_s
  end
  def self.put(parent, st, v)
    if st[0, 1] == '@'
      parent.instance_variable_set(st, v)
    else
      parent[st[1..-2].to_i] = v
    end
  end
  # a new value of the same kind as the current one (numbers stay whole numbers, switches stay on/off)
  def self.convert(cur, text)
    return nil unless text =~ /\A-?\d{1,12}(\.\d{1,6})?\z/
    if cur == true || cur == false
      text.to_f != 0
    elsif cur.is_a?(Integer)
      text.to_f.round
    elsif cur.is_a?(Float)
      text.to_f
    end
  end
  def self.write(path, text)
    r = resolve(path)
    return 'ERR missing' if r.nil?
    parent, st, cur = r
    return 'ERR not a number' if kind(cur).nil?
    v = convert(cur, text)
    return 'ERR value' if v.nil?
    put(parent, st, v)
    'OK'
  end
  # values kept every frame while held; a hold ends 5 s after its last renewal
  def self.tick
    return if @holds.empty?
    now = Time.now.to_f
    @holds.keys.each do |path|
      text, until_t = @holds[path]
      if now > until_t
        @holds.delete(path)
        next
      end
      r = resolve(path)
      next if r.nil?
      parent, st, cur = r
      v = convert(cur, text)
      put(parent, st, v) if !v.nil? && cur != v
    end
  rescue Exception
  end
  def self.label(path, o, out)
    n = o.instance_variable_get('@name') if ivars(o).include?('@name')
    out << "#name\t#{path}\t#{n}" if n.is_a?(String) && n.size > 0 && n.size < 60
  end
  # every number / switch reachable from the $game_ globals: breadth-first, game objects only
  def self.scan
    out = []
    names = {}
    begin
      vs = $data_system.variables
      ss = $data_system.switches
    rescue Exception
      vs = []
      ss = []
    end
    queue = []
    global_variables.map { |g| g.to_s }.sort.each do |g|
      next unless g =~ /\A\$game_[a-z_]{1,40}\z/
      o = eval(g)
      queue << [g, o, 0] if !o.nil? && walkable?(o)
    end
    seen = {}
    done = 0
    while (e = queue.shift)
      path, o, depth = e
      next if seen[o.object_id]
      seen[o.object_id] = true
      done += 1
      break if done > OBJ_MAX || out.size > ROW_MAX
      label(path, o, out) unless o.is_a?(Array) || o.is_a?(Hash)
      if o.is_a?(Array)
        list = path =~ /\A\$game_(variables|switches)\.@data\z/
        names_of = path.index('$game_variables') == 0 ? vs : ss
        o.each_with_index do |v, i|
          break if i > (list ? 5000 : 60)
          p = "#{path}[#{i}]"
          k = kind(v)
          if k
            if list
              nm = names_of[i].to_s rescue ''
              next if nm.strip.empty? && (v == 0 || v == false || v.nil?)
              out << "#{p}\t#{k}\t#{show(v)}\t#{nm.strip[0, 60]}"
            else
              out << "#{p}\t#{k}\t#{show(v)}"
            end
          elsif !v.nil? && depth < 4 && walkable?(v) && !v.is_a?(Hash)
            queue << [p, v, depth + 1]
          end
        end
      elsif !o.is_a?(Hash)
        ivars(o).sort.each do |iv|
          v = o.instance_variable_get(iv)
          p = "#{path}.#{iv}"
          k = kind(v)
          if k
            out << "#{p}\t#{k}\t#{show(v)}"
          elsif !v.nil? && depth < 4 && walkable?(v) && !v.is_a?(Hash)
            queue << [p, v, depth + 1]
          end
        end
      end
    end
    out << "#stat\t#{done}\t#{queue.size}\t#{out.size}"
    out.join("\n")
  end
  def self.run(line)
    w = line.split(' ')
    cmd = w.shift
    ok = lambda { |p| p =~ /\A\$game_[a-z_]{1,40}(\.@[A-Za-z_][A-Za-z0-9_]{0,63}(\[\d{1,5}\]){0,3}){1,7}\z/ }
    case cmd
    when 'ping'
      reply("OK CheeseDigg-Ruby 1 #{RUBY_VERSION}")
    when 'scan'
      reply(scan)
    when 'keys'
      p = w[0].to_s
      o = p =~ /\A\$game_[a-z_]{1,40}\z/ ? root(p) : (ok.call(p) ? (resolve(p) || [])[2] : nil)
      if o.nil?
        reply('ERR missing')
      elsif o.is_a?(Array)
        reply((0...[o.size, 200].min).map { |i| "[#{i}]\t#{rclass(o[i])}" }.join("\n"))
      else
        reply("#class\t#{rclass(o)}\n" + ivars(o).sort.map { |iv| "#{iv}\t#{rclass(o.instance_variable_get(iv))}" }.join("\n"))
      end
    when 'read'
      reply(w.first(128).map { |p| r = ok.call(p) ? resolve(p) : nil; r && kind(r[2]) ? "#{p}\t#{kind(r[2])}\t#{show(r[2])}" : "#{p}\t-" }.join("\n"))
    when 'write'
      reply(ok.call(w[0].to_s) ? write(w[0], w[1].to_s) : 'ERR missing')
    when 'hold'
      p = w[0].to_s
      if !ok.call(p)
        reply('ERR missing')
      elsif !@holds.key?(p) && @holds.size >= 64
        reply('ERR too many')
      else
        r = write(p, w[1].to_s)
        @holds[p] = [w[1].to_s, Time.now.to_f + 5.0] if r == 'OK'
        reply(r)
      end
    when 'unhold'
      w.each { |p| @holds.delete(p) }
      reply('OK')
    when 'unholdall'
      @holds.clear
      reply('OK')
    when 'holds'
      reply(@holds.keys.join("\n"))
    else
      reply('ERR unknown command')
    end
  rescue Exception => e
    reply("ERR ruby #{e.class}")
  end
end
