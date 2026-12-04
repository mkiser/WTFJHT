require "date"

module Collect
  REQUIRED = %w(last_day time_zone api_base).freeze

  def self.closes_at(last_day, time_zone)
    day = last_day.is_a?(Date) ? last_day : Date.iso8601(last_day.to_s)
    after = day + 1
    zone = time_zone.to_s
    raise ArgumentError, "collect time_zone is required" if zone.empty?
    raise ArgumentError, "collect time_zone #{zone} is not a known zone" unless File.file?(File.join("/usr/share/zoneinfo", zone))
    previous = ENV["TZ"]
    begin
      ENV["TZ"] = zone
      local = Time.local(after.year, after.month, after.day, 0, 0, 0)
      unless local.year == after.year && local.month == after.month && local.day == after.day &&
             local.hour.zero? && local.min.zero? && local.sec.zero?
        raise ArgumentError, "#{after} has no unambiguous midnight in #{zone}"
      end
      midnights = (-104..104).map { |step| local + step * 900 }.count do |t|
        lt = t.localtime
        lt.year == after.year && lt.month == after.month && lt.day == after.day && lt.hour.zero? && lt.min.zero? && lt.sec.zero?
      end
      raise ArgumentError, "#{after} has #{midnights} local midnights in #{zone}" unless midnights == 1
      local.getutc.strftime("%Y-%m-%dT%H:%M:%SZ")
    ensure
      ENV["TZ"] = previous
    end
  end

  def self.facts(name, data)
    source = data.key?("last_day") ? data : (data["edition"].is_a?(Hash) ? data["edition"] : {})
    pick = ->(key) { data.key?(key) ? data[key] : source[key] }
    missing = REQUIRED.reject { |key| value = pick.call(key); value && !value.to_s.empty? }
    raise ArgumentError, "_data/#{name}.yml sets collect_live but lacks #{missing.join(', ')}" unless missing.empty?
    closes = closes_at(pick.call("last_day"), pick.call("time_zone"))
    edition = data.key?("last_day") ? data["edition"] : source["edition"]
    {
      "edition" => edition.to_s,
      "last_day" => pick.call("last_day").to_s,
      "time_zone" => pick.call("time_zone").to_s,
      "closes_at" => closes,
      "api_base" => pick.call("api_base").to_s,
      "turnstile_site_key" => pick.call("turnstile_site_key").to_s,
      "limits" => pick.call("limits") || {},
    }
  end

  class Generator < Jekyll::Generator
    safe true
    priority :highest

    def generate(site)
      site.data.each do |name, data|
        next unless data.is_a?(Hash) && data["collect_live"] == true
        projection = Collect.facts(name, data)
        data["closes_at"] = projection["closes_at"]
        data["collect"] = projection
      end
    end
  end
end
