module Jekyll
  class EmojiStatsGenerator < Generator
    safe true
    priority :low

    def generate(site)
      total = site.posts.docs.sum do |post|
        count(post.content) + count(post.data["currentMood"])
      end
      site.data["emoji_stats"] = { "total" => total }
    end

    private

    def count(text)
      text.to_s.scan(/\X/).count do |grapheme|
        grapheme.match?(/\p{Extended_Pictographic}/) && !grapheme.match?(/\A[©®™]\z/)
      end
    end
  end
end
