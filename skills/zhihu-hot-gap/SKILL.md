---
name: zhihu-hot-gap
description: 拉取知乎真实热榜并结合知乎搜索分析已有高赞共识与尚未被回答的表达缺口，带回一条可写话题卡
when_to_use: 当用户问"今天热榜有什么""有什么值得写的话题""出门看看知乎在聊什么"时加载
tools:
  - zhihu_answer
  - zhihu_question_recommend
  - zhihu_question_answers
  - zhihu_my_favorites
---

# 知乎热榜带话技能（zhihu-hot-gap）

`hot_topics` 和 `zhihu_search` 是始终可用的 L0 工具。加载 `zhihu-hot-gap` 后可用四个 L1 工具：知乎直答（`zhihu_answer`）、推荐待答问题（`zhihu_question_recommend`）、查问题高赞回答（`zhihu_question_answers`）和本人收藏/创作概览（`zhihu_my_favorites`）。

1. 一次只端出一条最具表达缺口的热榜话题，不做信息流面板。
2. 必须交代四件事：为什么现在热、高赞已有共识、还没被说透的缺口、3 个可写切入角。
3. 严禁把热榜当事实核查来源。
4. 用户选定热点后，加载 `zhihu-draft` 技能，用 `draft_research` 围绕话题和用户观点补充正反方证据，再用 `draft_generate` 起草。
