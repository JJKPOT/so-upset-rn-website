-- WebsiteSync: keeps the game's website up to date, live (the site: see ServerStorage.WebsiteConfig).
--  * Every ~2 seconds each server sends: who's in it, every data store save since last time (ServerStorage.WebsiteData
--    catches them the moment they happen) and every log (the same ones DiscordLogs sends to Discord: Discord is just
--    the second copy now, in case anything happens to the site).
--  * Full backup: when the site asks (every few hours, or "Back up everything now" in the dashboard), ONE server reads
--    every data store and leaderboard from start to end and sends it all, slowly, leaving room for the game's own saves.
--  * Restore: when a restore into this game is started in the dashboard, a server takes it and writes the backup into
--    this game's data stores (straight to Roblox, not copied back to the site).
--  * Site down: saves and logs wait here and go when it's back. Studio: saves are sent (they're real saves); logs only
--    with the attribute LogInStudio = true.

local Players = game:GetService("Players")
local HttpService = game:GetService("HttpService")
local RunService = game:GetService("RunService")
local ServerStorage = game:GetService("ServerStorage")
local DataStoreService = game:GetService("DataStoreService") -- (the real one: backups / restores aren't copied back)

local WebsiteData = require(ServerStorage:WaitForChild("WebsiteData"))
local configModule = ServerStorage:WaitForChild("WebsiteConfig", 30)
local config = configModule and require(configModule) or {}
local URL = tostring(config.Url or ""):gsub("%s", ""):gsub("/+$", "")
local KEY = tostring(config.Key or ""):gsub("%s", "")

local STUDIO = RunService:IsStudio()
local IMPORTING = STUDIO and script:GetAttribute("ImportFromStudio") == true -- (Studio test that sends the full backup: see below)
local LOGS_ON = not STUDIO or script:GetAttribute("LogInStudio") == true
local SERVER_ID = game.JobId ~= "" and game.JobId or ("studio-" .. HttpService:GenerateGUID(false))
local STARTED = workspace:GetServerTimeNow()

-- leaderboards (ordered data stores) can't be listed, so a full backup reads these plus any the game opens
local ORDERED = {
	"TopTimePlayed",
	"ChessWins_AllTime_v1", "ChessWins_Monthly_v1", "ChessWins_Daily_v1",
	"TimebombWins_AllTime_v1", "TimebombWins_Monthly_v1", "TimebombWins_Daily_v1", "TimebombFFAKills_v1",
	"DonationBoard_Donated_v1", "DonationBoard_Raised_v1", "DonationBoard_ToGame_v1", "DonationBoard_ToPlayers_v1",
	"DonationBoard_Live_v1", "LiveDonationsBoard_v1", "TopSpenders_v1",
}

-- logs from DiscordLogs (ServerStorage.WebsiteLog:Fire(channel, data))
local logEvent = ServerStorage:FindFirstChild("WebsiteLog") or Instance.new("BindableEvent")
logEvent.Name = "WebsiteLog"
logEvent.Parent = ServerStorage

if URL == "" or KEY == "" then
	warn("[WebsiteSync] no website set up (ServerStorage.WebsiteConfig): not sending anything")
	return
end

local logs = {}
local MAX_LOGS = 3000
logEvent.Event:Connect(function(channel, data)
	if not LOGS_ON or type(data) ~= "table" then
		return
	end
	local fields
	if type(data.Fields) == "table" then
		fields = {}
		for _, f in ipairs(data.Fields) do
			if type(f) == "table" and f[1] ~= nil and f[2] ~= nil and tostring(f[2]) ~= "" then
				table.insert(fields, { tostring(f[1]):sub(1, 200), tostring(f[2]):sub(1, 1000) })
			end
		end
	end
	local player = typeof(data.Player) == "Instance" and data.Player or nil
	table.insert(logs, {
		ch = tostring(channel),
		at = workspace:GetServerTimeNow(),
		t = data.Title and tostring(data.Title):sub(1, 300) or nil,
		d = data.Description and tostring(data.Description):sub(1, 4000) or nil,
		line = data.Line and tostring(data.Line):sub(1, 1000) or nil,
		f = fields,
		uid = tonumber(data.UserId) or (player and player.UserId) or nil,
		un = data.Name and tostring(data.Name) or (player and player.Name) or nil,
	})
	if #logs > MAX_LOGS then
		table.remove(logs, 1)
	end
end)

----------------------------------------------------------------------------------
-- talking to the site
----------------------------------------------------------------------------------
local HEADERS = { ["X-Game-Key"] = KEY }
local function post(path, body)
	local okEncode, json = pcall(HttpService.JSONEncode, HttpService, body)
	if not okEncode then
		return nil, "couldn't encode"
	end
	local ok, res = pcall(HttpService.PostAsync, HttpService, URL .. path, json, Enum.HttpContentType.ApplicationJson, true, HEADERS)
	if not ok then
		return nil, res
	end
	local okDecode, data = pcall(HttpService.JSONDecode, HttpService, res)
	return okDecode and data or nil
end

local function serverInfo(closing)
	local list = {}
	for _, p in ipairs(Players:GetPlayers()) do
		table.insert(list, { p.UserId, p.Name, p.DisplayName })
	end
	return {
		jobId = SERVER_ID,
		place = game.PlaceId,
		universe = game.GameId,
		players = list,
		maxPlayers = Players.MaxPlayers,
		startedAt = STARTED,
		privateServer = game.PrivateServerId ~= "",
		studio = STUDIO and not IMPORTING,
		closing = closing or nil,
	}
end

-- waits until the data store budget has room (leaving room for the game's own saves)
local function waitBudget(kind, keep)
	local waited = 0
	while DataStoreService:GetRequestBudgetForRequestType(kind) < (keep or 20) and waited < 120 do
		task.wait(1)
		waited += 1
	end
end

----------------------------------------------------------------------------------
-- full backup
----------------------------------------------------------------------------------
local scanning = false
local function runScan(scanId)
	if scanning then
		return
	end
	scanning = true
	local batch, size = {}, 0
	local stores, errors = 0, 0
	local function send(done)
		for _ = 1, 5 do
			local res = post("/api/game/scan", { id = scanId, data = batch, stores = stores, errors = errors, done = done or nil })
			if res then
				if IMPORTING then
					print(("[WebsiteSync] backup: sent %d more (%d stores so far)%s"):format(#batch, stores, done and ", DONE" or ""))
				end
				batch, size = {}, 0
				return true
			end
			task.wait(5)
		end
		return false
	end
	local function add(item)
		local okJson, json = pcall(HttpService.JSONEncode, HttpService, item)
		if not okJson then
			errors += 1
			return true
		end
		table.insert(batch, item)
		size += #json
		if #batch >= 250 or size > 700000 then
			return send(false)
		end
		return true
	end

	local alive = true
	-- every normal data store (all scopes)
	local okList, pages = pcall(DataStoreService.ListDataStoresAsync, DataStoreService)
	if okList then
		while alive do
			for _, info in ipairs(pages:GetCurrentPage()) do
				local name = info.DataStoreName
				stores += 1
				local options = Instance.new("DataStoreOptions")
				options.AllScopes = true
				local ds = DataStoreService:GetDataStore(name, "", options)
				waitBudget(Enum.DataStoreRequestType.ListAsync, 3)
				local okKeys, keyPages = pcall(ds.ListKeysAsync, ds, "", 100)
				if not okKeys then
					errors += 1
				else
					while alive do
						for _, k in ipairs(keyPages:GetCurrentPage()) do
							local full = k.KeyName
							local scope, key = string.match(full, "^(.-)/(.*)$")
							waitBudget(Enum.DataStoreRequestType.GetAsync, 20)
							local okGet, value, keyInfo = pcall(ds.GetAsync, ds, full)
							if not okGet then
								errors += 1
							elseif value ~= nil then
								local userIds
								if keyInfo then
									local okIds, ids = pcall(function()
										return keyInfo:GetUserIds()
									end)
									userIds = okIds and ids or nil
								end
								alive = add({ kind = "s", store = name, scope = scope or "global", key = key or full, value = value, userIds = userIds })
							end
							if not alive then
								break
							end
						end
						if keyPages.IsFinished or not alive then
							break
						end
						waitBudget(Enum.DataStoreRequestType.ListAsync, 3)
						if not pcall(keyPages.AdvanceToNextPageAsync, keyPages) then
							errors += 1
							break
						end
					end
				end
				if not alive then
					break
				end
			end
			if pages.IsFinished or not alive then
				break
			end
			waitBudget(Enum.DataStoreRequestType.ListAsync, 3)
			if not pcall(pages.AdvanceToNextPageAsync, pages) then
				errors += 1
				break
			end
		end
	else
		errors += 1
	end

	-- every leaderboard
	local ordered = {}
	for _, name in ipairs(ORDERED) do
		ordered[name .. "\0global"] = { store = name, scope = "global" }
	end
	for _, s in pairs(WebsiteData.Stores) do
		if s.kind == "o" then
			ordered[s.store .. "\0" .. s.scope] = { store = s.store, scope = s.scope }
		end
	end
	for _, o in pairs(ordered) do
		if not alive then
			break
		end
		stores += 1
		local ods = DataStoreService:GetOrderedDataStore(o.store, o.scope)
		waitBudget(Enum.DataStoreRequestType.GetSortedAsync, 3)
		local okSorted, sorted = pcall(ods.GetSortedAsync, ods, false, 100)
		if okSorted then
			while alive do
				for _, row in ipairs(sorted:GetCurrentPage()) do
					alive = add({ kind = "o", store = o.store, scope = o.scope, key = row.key, value = row.value })
					if not alive then
						break
					end
				end
				if sorted.IsFinished or not alive then
					break
				end
				waitBudget(Enum.DataStoreRequestType.GetSortedAsync, 3)
				if not pcall(sorted.AdvanceToNextPageAsync, sorted) then
					errors += 1
					break
				end
			end
		else
			errors += 1
		end
	end
	if alive then
		send(true)
	end
	scanning = false
end

----------------------------------------------------------------------------------
-- restore (into this game)
----------------------------------------------------------------------------------
local restoring = false
local function runRestore(job)
	if restoring then
		return
	end
	restoring = true
	local progress = nil
	local failures = 0
	while true do
		local res = post("/api/game/restore", { id = job.id, universe = game.GameId, jobId = SERVER_ID, progress = progress })
		if not res then
			failures += 1
			if failures > 12 then
				break -- (the site will hand it to a server again)
			end
			task.wait(5)
		else
			failures = 0
			progress = nil
			if res.done or res.stop or res.busy or type(res.entries) ~= "table" then
				break
			end
			local written, skipped, failed, last = 0, 0, 0, 0
			for _, e in ipairs(res.entries) do
				local scope = (e.scope and e.scope ~= "") and e.scope or "global"
				local ds = e.kind == "o" and DataStoreService:GetOrderedDataStore(e.store, scope) or DataStoreService:GetDataStore(e.store, scope)
				local write = true
				if res.mode == "missing" then
					waitBudget(Enum.DataStoreRequestType.GetAsync, 10)
					local okGet, existing = pcall(ds.GetAsync, ds, e.key)
					if not okGet or existing ~= nil then
						write = false
					end
				end
				if write then
					waitBudget(Enum.DataStoreRequestType.SetIncrementAsync, 10)
					local okSet
					if e.kind == "o" then
						okSet = pcall(ds.SetAsync, ds, e.key, math.floor(tonumber(e.value) or 0))
					else
						okSet = pcall(ds.SetAsync, ds, e.key, e.value, e.user and { e.user } or nil)
					end
					if okSet then
						written += 1
					else
						failed += 1
					end
				else
					skipped += 1
				end
				last = math.max(last, tonumber(e.r) or 0)
			end
			progress = { cursor = last, written = written, skipped = skipped, failed = failed }
		end
	end
	restoring = false
end

----------------------------------------------------------------------------------
-- the loop: every couple of seconds, everything new goes to the site
----------------------------------------------------------------------------------
local function takeLogs(count)
	local out = {}
	for _ = 1, math.min(count, #logs) do
		table.insert(out, table.remove(logs, 1))
	end
	return out
end

local function giveBackLogs(list)
	for i = #list, 1, -1 do
		table.insert(logs, 1, list[i])
	end
	while #logs > MAX_LOGS do
		table.remove(logs, 1)
	end
end

-- one send: up to ~700 KB of saves + up to 300 logs
local function takeData()
	local out, size = {}, 0
	while size < 700000 and #out < 400 and WebsiteData.pending() > 0 do
		local item = WebsiteData.take(1)[1]
		if item then
			local ok, json = pcall(HttpService.JSONEncode, HttpService, item)
			if ok then
				table.insert(out, item)
				size += #json
			end
		end
	end
	return out
end

local function syncOnce(closing)
	local data = takeData()
	local sentLogs = takeLogs(300)
	local res = post("/api/game/sync", { server = serverInfo(closing), data = data, logs = sentLogs })
	if not res then
		WebsiteData.giveBack(data)
		giveBackLogs(sentLogs)
		return nil
	end
	if res.scan and not scanning and not closing then
		if IMPORTING then
			print("[WebsiteSync] backup started")
		end
		task.spawn(runScan, res.scan)
	end
	if res.restore and not restoring and not closing then
		task.spawn(runRestore, res.restore)
	end
	return res
end

local closing = false
task.spawn(function()
	local wait = 2
	while not closing do
		local res = syncOnce(false)
		if res then
			wait = (WebsiteData.pending() > 0 or #logs > 0) and 0.5 or math.clamp(tonumber(res.interval) or 2, 1, 15)
		else
			wait = math.min(wait * 2, 30) -- (site down: try again, slower and slower)
		end
		task.wait(wait)
	end
end)

-- the server's shutting down: let the game's own saves on leave happen, then send everything that's left
game:BindToClose(function()
	task.wait(4)
	closing = true
	for _ = 1, 4 do
		syncOnce(true)
		if WebsiteData.pending() == 0 and #logs == 0 then
			break
		end
	end
end)
