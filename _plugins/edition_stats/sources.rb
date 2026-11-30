require "nokogiri"
require "uri"

module EditionStats
  module Sources
    NON_SOURCE_HOSTS = %w[
      whatthefuckjusthappenedtoday.com wtfjusthappenedtoday.com wtfjht.com wtf.is
      cottonbureau.com
    ].freeze
    NON_EDITORIAL = "aside, footer, nav, pre, code, blockquote.twitter-tweet, .editors-note, a[rel~='sponsored']".freeze
    TRACKING_KEYS = %w[
      utm_source utm_medium utm_campaign utm_id utm_term utm_content
      utm_source_platform utm_creative_format utm_marketing_tactic
      gclid fbclid mc_cid mc_eid
    ].freeze

    module_function

    def urls(html)
      body = Nokogiri::HTML.fragment(html)
      body.css(NON_EDITORIAL).remove
      body.css("a[href]").filter_map { |link| source_url(link["href"]) }.uniq
    end

    def source_url(href)
      href = href.strip
      href = "https:#{href}" if href.start_with?("//")
      uri = URI.parse(href)
      return unless uri.is_a?(URI::HTTP) && uri.host && !uri.userinfo

      host = uri.host.downcase
      return if NON_SOURCE_HOSTS.any? { |domain| host == domain || host.end_with?(".#{domain}") }

      # Section jumps are the same document. Preserve hash routes and meaningful
      # query parameters (including their spelling and order).
      uri.fragment = nil unless uri.fragment&.start_with?("/", "!/")
      if uri.query
        query = uri.query.split("&").reject { |part| TRACKING_KEYS.include?(part.split("=", 2).first.to_s.downcase) }
        uri.query = query.empty? ? nil : query.join("&")
      end

      uri.normalize.to_s
    rescue URI::InvalidURIError
      nil
    end
  end
end
