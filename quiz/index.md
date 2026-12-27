---
layout: quiz
title: "The Year in WTF News Quiz"
description: "15 questions about WTF happened in 2026. How much do you remember?"
permalink: /quiz/
---

{%- assign sorted_quizzes = site.data.quizzes | sort -%}
{%- assign latest_pair = nil -%}
{%- for pair in sorted_quizzes reversed -%}
{%- if pair[1].status == "published" -%}
{%- assign latest_pair = pair -%}
{%- break -%}
{%- endif -%}
{%- endfor -%}

{%- assign q_day_urls_json = "{}" -%}
{%- if latest_pair -%}
  {%- assign all_day_nums = latest_pair[1].editions | default: empty -%}
  {%- for q in latest_pair[1].questions -%}
    {%- if q.source_day -%}
      {%- assign all_day_nums = all_day_nums | push: q.source_day -%}
    {%- endif -%}
  {%- endfor -%}
  {%- assign all_day_nums = all_day_nums | uniq -%}
  {%- capture q_pairs_raw -%}
    {%- assign q_is_first = true -%}
    {%- for day_num in all_day_nums -%}
      {%- assign day_title = "Day " | append: day_num -%}
      {%- for post in site.posts -%}
        {%- if post.title == day_title -%}
          {%- if q_is_first == false -%},{%- endif -%}
"{{ day_num }}":"{{ post.url | relative_url }}"
          {%- assign q_is_first = false -%}
          {%- break -%}
        {%- endif -%}
      {%- endfor -%}
    {%- endfor -%}
  {%- endcapture -%}
  {%- assign q_day_urls_json = "{" | append: q_pairs_raw | append: "}" -%}
{%- endif -%}

<div class="quiz-header">
<h1>The Year in WTF News Quiz</h1>
{%- if latest_pair %}
<p class="quiz-week">{{ latest_pair[1].week_label }}</p>
<p class="quiz-intro">15 questions about WTF happened in 2026. How much do you remember?</p>
{%- endif %}
</div>

{%- if latest_pair %}
<div id="wtfjht-quiz"
data-quiz='{{ latest_pair[1] | jsonify | xml_escape }}'
data-day-urls='{{ q_day_urls_json | xml_escape }}'
data-api-url="https://whatthefuckjusthappenedtoday.com">
</div>
{%- else %}
<div class="quiz-empty">
<p>No quiz available yet. Check back Friday!</p>
</div>
{%- endif %}
