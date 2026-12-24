-- WebsiteData: copies every data store save to the game's website the moment it happens.
-- Server scripts get the DataStoreService through this instead of straight from game:GetService:
--     local DataStoreService = require(game:GetService("ServerStorage"):WaitForChild("WebsiteData")).wrap(game:GetService("DataStoreService"))
-- Everything works exactly as before. After every SetAsync / UpdateAsync / IncrementAsync / RemoveAsync that works,
-- the new value is queued here and ServerScriptService.WebsiteSync sends it to the site (within about 2 seconds).
-- If the site is down the newest value of each key waits here and goes when it's back.

local WebsiteData = {}

WebsiteData.Queue = {} -- [id] = { kind, store, scope, key, value, del, userIds } (the newest value of each key)
WebsiteData.Order = {} -- the ids, oldest first
WebsiteData.Stores = {} -- every store the game has opened: [id] = { kind, store, scope } (full backups read the ordered ones)

local MAX_QUEUED = 6000

local function idOf(kind, store, scope, key)
	return kind .. "\0" .. store .. "\0" .. scope .. "\0" .. tostring(key)
end

local function queue(kind, store, scope, key, value, del, userIds)
	local id = idOf(kind, store, scope, key)
	if not WebsiteData.Queue[id] then
		if #WebsiteData.Order >= MAX_QUEUED then
			return -- (the site's been down a long time: keep what's waiting)
		end
		table.insert(WebsiteData.Order, id)
	end
	WebsiteData.Queue[id] = {
		kind = kind,
		store = store,
		scope = scope,
		key = tostring(key),
		value = value,
		del = del or nil,
		userIds = type(userIds) == "table" and userIds or nil,
	}
end

-- (WebsiteSync) the next changes to send, oldest first
function WebsiteData.take(count)
	local out = {}
	while #out < count and #WebsiteData.Order > 0 do
		local id = table.remove(WebsiteData.Order, 1)
		local item = WebsiteData.Queue[id]
		WebsiteData.Queue[id] = nil
		if item then
			table.insert(out, item)
		end
	end
	return out
end

-- (WebsiteSync) sending failed: put them back, unless the key has been saved again since
function WebsiteData.giveBack(items)
	for i = #items, 1, -1 do
		local item = items[i]
		local id = idOf(item.kind, item.store, item.scope, item.key)
		if not WebsiteData.Queue[id] then
			WebsiteData.Queue[id] = item
			table.insert(WebsiteData.Order, 1, id)
		end
	end
end

function WebsiteData.pending()
	return #WebsiteData.Order
end

local function userIdsOf(keyInfo)
	if typeof(keyInfo) ~= "Instance" then
		return nil
	end
	local ok, ids = pcall(function()
		return keyInfo:GetUserIds()
	end)
	return ok and ids or nil
end

-- a store that works like the real one, and reports its saves
local storeCache = {}
local function wrapStore(real, kind, name, scope)
	local cacheId = kind .. "\0" .. name .. "\0" .. scope
	if storeCache[cacheId] then
		return storeCache[cacheId]
	end
	WebsiteData.Stores[cacheId] = { kind = kind, store = name, scope = scope }
	local own = {}
	function own.SetAsync(_, key, value, userIds, options)
		local result
		if kind == "o" then
			result = real:SetAsync(key, value)
		else
			result = real:SetAsync(key, value, userIds, options)
		end
		queue(kind, name, scope, key, value, false, userIds)
		return result
	end
	function own.UpdateAsync(_, key, transform, ...)
		local newValue, keyInfo = real:UpdateAsync(key, transform, ...)
		if newValue ~= nil then
			queue(kind, name, scope, key, newValue, false, userIdsOf(keyInfo))
		end
		return newValue, keyInfo
	end
	function own.IncrementAsync(_, key, delta, ...)
		local newValue, keyInfo = real:IncrementAsync(key, delta, ...)
		queue(kind, name, scope, key, newValue, false, userIdsOf(keyInfo))
		return newValue, keyInfo
	end
	function own.RemoveAsync(_, key, ...)
		local old, keyInfo = real:RemoveAsync(key, ...)
		queue(kind, name, scope, key, nil, true)
		return old, keyInfo
	end
	local proxy = setmetatable({}, {
		__index = function(_, k)
			if own[k] then
				return own[k]
			end
			local v = real[k]
			if type(v) == "function" then
				return function(_, ...)
					return v(real, ...)
				end
			end
			return v
		end,
		__tostring = function()
			return tostring(real)
		end,
	})
	storeCache[cacheId] = proxy
	return proxy
end

local serviceProxy
function WebsiteData.wrap(service)
	service = service or game:GetService("DataStoreService")
	if serviceProxy then
		return serviceProxy
	end
	local own = {}
	function own.GetDataStore(_, name, scope, options)
		local real = service:GetDataStore(name, scope, options)
		return wrapStore(real, "s", tostring(name), (scope and scope ~= "") and tostring(scope) or "global")
	end
	function own.GetOrderedDataStore(_, name, scope)
		local real = service:GetOrderedDataStore(name, scope)
		return wrapStore(real, "o", tostring(name), (scope and scope ~= "") and tostring(scope) or "global")
	end
	function own.GetGlobalDataStore()
		return wrapStore(service:GetGlobalDataStore(), "s", "(global)", "global")
	end
	serviceProxy = setmetatable({}, {
		__index = function(_, k)
			if own[k] then
				return own[k]
			end
			local v = service[k]
			if type(v) == "function" then
				return function(_, ...)
					return v(service, ...)
				end
			end
			return v
		end,
		__tostring = function()
			return tostring(service)
		end,
	})
	return serviceProxy
end

return WebsiteData
