JB Traffic 实时版部署说明

1. 将本 ZIP 解压。
2. 把解压后的所有内容上传/部署到 Netlify（需要包含 netlify 文件夹及 netlify.toml）。
3. 在 Netlify 网站后台：Site configuration / Environment variables，新增：
   Key: GOOGLE_MAPS_API_KEY
   Value: 你的 Google Maps Platform API Key
   Scope 至少包含 Functions。
4. Google Cloud 项目必须启用 Routes API，并启用 Billing。
5. 设置环境变量后重新部署。
6. 打开 Netlify 网站域名，选择出发地点，点击「查询实时交通」。

安全：
- 不要把 Google API Key 写进 index.html 或发到群组。
- API Key 应限制可用 API 为 Routes API；后续建议增加配额/预算告警。
- 本版本每次查询会请求 24 条路线矩阵元素，TRAFFIC_AWARE_OPTIMAL 属于较高等级计费。请先设置配额并小量测试。
- EDL 独立北上/南下与 CCTV 尚未接入，本版不会伪造 EDL 实时数据。
- 拥堵颜色为本 App 按实时/正常车程比例推算，并非 Google 官方拥堵等级。
