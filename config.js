// アプリ内蔵のAI接続先（中継サーバー：Cloudflare Worker、コードは worker/ ）。
// Gemini APIキーは中継サーバー側の秘密の設定にだけ保存され、このページには含まれません。
// 利用者が「AIの設定」に自分のキーを保存した場合は、そのキーでGoogleに直接つなぎます。
window.CC_PROXY_URL = "https://careercon-gemini.nakanohidekatsu.workers.dev/v1beta";
