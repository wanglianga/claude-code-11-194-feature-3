# 走针回放验收报告

生成时间：2026-12-11T15:57:48.916Z

## 验收条件（与题目一致）

| 项 | 值 |
| --- | --- |
| 视口 | 800×680（deviceScaleFactor=1） |
| 缓存 | 全新 BrowserContext + Network.clearBrowserCache |
| CPU 降速 | 4× |
| 下载限速 | 4 MiB/s；往返延迟 100 ms |
| 浏览器 | /home/node/.cache/ms-playwright/chromium_headless_shell-1255/chrome-headless-shell-linux64/chrome-headless-shell |

## 题目要求记录的推演量

| 场景 | 梭号 | 重新推演记录条数 | 额外保留完整状态数 | 出画计算 ms |
| --- | --- | --- | --- | --- |
| 冷开直跳 | 137 | **40** | **2** | 3.5 |
| 120–128 来回后再查 | 137 | **9** | **2** | 2 |

- 冷开直跳到第 137 梭（页面内“操作→出画”，不含 Playwright 协议开销）：**13.7 ms**（限值 380 ms；含协议开销的 Node 墙钟 27 ms）。
- 来回逐梭 120–128 后再查 137（同一口径）：**7.7 ms**（限值 380 ms；Node 墙钟 20 ms）。
- 倒放连续有效画面 p95：**59.4 ms**（28 帧，限值 150 ms）。

## 全部检查结果

| 结果 | 检查 | 明细 |
| --- | --- | --- |
| ✅ PASS | R 走针回放页面可用（/rehearsal/ 打开并落到第 0 梭） | {"navMs":978,"initWait":{"ok":true,"elapsedMs":52,"paint":"A:0"}} |
| ✅ PASS | R 跳梭下拉含 0..179 共 180 个梭号 | {"jumpCount":180} |
| ✅ PASS | R 推演引擎内置用例全通过（A/B 断档、复位、顺序前进、来回重演） | {"total":16,"fails":[]} |
| ✅ PASS | R 冷开直跳第 137 梭在 380ms 内正确出画 | {"pageActionMs":13.7,"nodeWallMs":27,"paint":"A:137","mismatches":0} |
| ✅ PASS | R 冷开第 137 梭梭号显示正确 | {"status":"A 批 · 第 137 梭 · 增量记录","sequence":"137"} |
| ✅ PASS | R 冷开第 137 梭画面逐像素正确（独立复算） | {"mismatches":0,"actualBytes":1024000,"expectedBytes":1024000} |
| ✅ PASS | R 冷开 137 出画时画布内容即正确（页面内校验和） | {"hash":2497139805,"expected":2497139805} |
| ✅ PASS | R 冷开远跳记录重新推演条数与额外保留状态数 | {"frame":{"seq":137,"replayedRecords":40,"retainedStates":2,"computeMs":3.5}} |
| ✅ PASS | R 逐梭来回第 120–128 梭均可出画 | {"steps":25,"last":[{"s":125,"ms":7.9,"ok":true},{"s":126,"ms":5.3,"ok":true},{"s":127,"ms":5.5,"ok":true},{"s":128,"ms":9,"ok":true}]} |
| ✅ PASS | R 来回查看 120–128 后再查 137 在 380ms 内正确出画 | {"pageActionMs":7.7,"nodeWallMs":20,"mismatches":0} |
| ✅ PASS | R 沿梭来回后 137 的重新推演条数与额外保留状态数 | {"frame":{"seq":137,"replayedRecords":9,"retainedStates":2,"computeMs":2}} |
| ✅ PASS | R 倒放连续有效画面间隔 p95 ≤150ms | {"frames":28,"p95":59.4,"min":14.700000000011642,"max":73.29999999998836} |
| ✅ PASS | R 倒放停止时画面与所示梭号一致 | {"sequence":"109","mismatches":0} |
| ✅ PASS | R 复位梭 97 逐像素正确（复位记录重新提供状态） | {"mismatches":0,"actualBytes":1024000,"expectedBytes":1024000} |
| ✅ PASS | R 倒放经过断档前一梭即停止并显示原因 | {"sequence":"96","message":"倒放停止：第 82 梭起断档：第 82–96 梭无法推演，须待第 97 梭复位记录重新提供状态","veil":true,"run":{"from":97,"to":97,"frames":0}} |
| ✅ PASS | R 断档停止后画布切为断档提示，不沿用断档前的图 | {"paint":"A:gap:96","state":"gap","blocked":{"at":3751.600000000006,"sequence":96,"reason":"第 82 梭起断档：第 82–96 梭无法推演，须待第 97 梭复位记录重新提供状态","source":"reverse"}} |
| ✅ PASS | R 断档区段 82–96 不可推演且给出原因 | [{"seq":82,"reachable":"0","message":"第 82 梭缺记录：试织机在此停机，未留下本梭的相对上一梭变化","veil":true,"memoDisabled":true},{"seq":83,"reachable":"0","message":"第 82 梭起断档：第 82–96 梭无法推演，须待第 97 梭复位记录重新提供状态","veil":true,"memoDisabled":true},{"seq":96,"reachable":"0","message":"第 82 梭起断档：第 82–96 梭无法推演，须待第 97 梭复位记录重新提供状态","veil":true,"memoDisabled":true}] |
| ✅ PASS | R 复位后第 120 梭可继续正确推演 | {"wait":{"ok":true,"elapsedMs":16,"paint":"A:120"},"mismatch":0} |
| ✅ PASS | R 点选探针映射到正确物理格与色号 | {"probe":{"warp":210,"slat":64,"value":"3"},"expectedValue":3} |
| ✅ PASS | R 签认的故障标记固定批次与梭号并保存实际色号 | {"id":"cb867a31-625f-4758-bff2-622b16480a6c","batch":0,"batchId":"A","sequence":137,"warp":210,"slat":64,"value":3,"dot":3,"lift":37,"signedAt":1797004667671} |
| ✅ PASS | R 移动游标后已签认记录仍固定第 137 梭 | {"receiptText":"A 批 · 第 137 梭 · 经纱 210 · 纬纱 64 · 色号 3","sequence":137} |
| ✅ PASS | R 重开后从记录回到同批同梭并核对画面与故障点 | {"reopenWait":{"ok":true,"elapsedMs":14,"paint":"A:137"},"batch":"A","sequence":"137","probe":{"warp":210,"slat":64,"value":"3"},"mismatches":0} |
| ✅ PASS | R B 批第 83 梭断档、第 98 梭复位、第 137 梭正确 | {"bGap":{"seq":"83","message":"第 83 梭缺记录：试织机在此停机，未留下本梭的相对上一梭变化"},"bResetMismatch":0,"b137Mismatch":0} |
| ✅ PASS | 全程无未捕获页面错误或 console.error | [] |

**总体结论：ALL CHECKS PASSED**（24/24）
