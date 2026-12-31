
export const SETTINGS_EXECUTION_DICT = {
    "Local CLI is hidden on deployed sites for now. BYOK is used; your saved choice is unchanged.": "デプロイ済みサイトでは、Local CLI は現在非表示です。BYOK を使用します。保存済みの選択は変更されません。",
    "AI agent": "AI エージェント",
    "Detected on this computer.": "このコンピューターで検出されました。",
    "Authentication required. Sign in before sending.": "認証が必要です。送信する前にログインしてください。",
    "No API key saved on the server. Save one first.": "サーバーに API キーが保存されていません。先にキーを保存してください。",
    "Your saved key is for a different provider. Paste a key for this one.": "保存されているキーは別のプロバイダー用です。このプロバイダーのキーを貼り付けてください。",
    "Your saved key has no provider saved with it. Paste the key again to test it.": "保存されているキーにはプロバイダーが保存されていません。テストするにはキーをもう一度貼り付けてください。",
    "Saved to the server, encrypted.": "暗号化されてサーバーに保存済みです。",
    "Settings saved.": "設定を保存しました。",
    "Stored on the server, encrypted. Paste a new key to replace it.":
      "暗号化されてサーバーに保存されています。置き換えるには新しいキーを貼り付けてください。",
    "Detected on the {productName} server, not on your own computer.": "自分のコンピューターではなく、{productName}サーバー上で検出されました。",
  };

export const copy = {
  ...SETTINGS_EXECUTION_DICT,
};
