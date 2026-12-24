-- WebsiteConfig: where the game's website is (ServerScriptService.WebsiteSync reads this). Server only: keep it secret.
-- Url = the site's address, e.g. "https://your-site.up.railway.app" (no slash at the end)
-- Key = the game key from the site (Dashboard > Settings > Connect the game > Copy)
-- Both empty = the game doesn't talk to the website (everything else still works).
return {
	Url = "",
	Key = "",
}
