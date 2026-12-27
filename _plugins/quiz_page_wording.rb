module Jekyll
  class QuizPageWordingGenerator < Generator
    safe true
    priority :low

    def generate(site)
      page = site.pages.find { |candidate| candidate.url == '/quiz/' }
      return unless page

      quizzes = (site.data['quizzes'] || {}).sort.map(&:last)
      quiz = quizzes.reverse.find { |candidate| candidate['status'] == 'published' }
      return unless quiz

      apply(page, quiz['title'], 'title', 'heading')
      apply(page, quiz['intro'], 'description', 'intro')
      apply(page, quiz['share_text'], 'share_text')
    end

    private

    def apply(page, value, *keys)
      text = value.to_s.strip
      return if text.empty?

      keys.each { |key| page.data[key] = text }
    end
  end
end
