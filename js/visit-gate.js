/* Classic script: runs in <head> before the app paints. */
(function (root) {
  var FLAG = "gather-visited-v1";
  var CLASS_KEY = "participation-record-v1";
  var LICENCE_KEY = "gather-licence-v1";
  var LANG_KEY = "class-record-language";
  var BOT_RE = /bot|crawl|spider|slurp|bingpreview|facebookexternalhit|embedly|quora|pinterest|redditbot|applebot|yandex|baidu|duckduck|semrush|ahrefs|mj12bot|dotbot|petalbot|bytespider|gptbot|claudebot|anthropic|ccbot|google-inspectiontool|storebot-google|adsbot-google|mediapartners-google|feedfetcher|ia_archiver|linkedinbot|twitterbot|whatsapp|telegrambot|discordbot|skypeuripreview|vkshare|preview/i;
  var RETURN_PARAMS = ["checkout", "session_id", "portal", "licence", "licence_key", "code", "state", "access_token", "id_token", "error", "scope"];

  function isAppRoot(pathname) {
    return pathname === "/" || pathname === "/index.html";
  }

  function markVisited(storage) {
    try {
      storage.setItem(FLAG, "1");
      return true;
    } catch (error) {
      return false;
    }
  }

  function readStorage(storage) {
    try {
      var probe = "__gather_visit_probe__";
      storage.setItem(probe, "1");
      storage.removeItem(probe);
      return storage;
    } catch (error) {
      return null;
    }
  }

  function classDataPresent(storage) {
    var raw = storage.getItem(CLASS_KEY);
    if (raw == null || raw === "") return false;
    try {
      var parsed = JSON.parse(raw);
      return Array.isArray(parsed && parsed.courses) && parsed.courses.length > 0;
    } catch (error) {
      return true;
    }
  }

  function licencePresent(storage) {
    var raw = storage.getItem(LICENCE_KEY);
    return raw != null && String(raw).trim() !== "";
  }

  function otherGatherDataPresent(storage) {
    for (var i = 0; i < storage.length; i += 1) {
      var key = storage.key(i);
      if (!key || key === FLAG || key === CLASS_KEY || key === LICENCE_KEY) continue;
      if (key.indexOf("class-record-") === 0 || key.indexOf("gather-") === 0 || key.indexOf("participation-record-") === 0) {
        return true;
      }
    }
    return false;
  }

  function flagSet(storage) {
    return storage.getItem(FLAG) === "1";
  }

  function isStandalone(nav, matchMedia) {
    try {
      if (typeof matchMedia === "function") {
        if (matchMedia("(display-mode: standalone)").matches) return true;
        if (matchMedia("(display-mode: fullscreen)").matches) return true;
        if (matchMedia("(display-mode: minimal-ui)").matches) return true;
        if (matchMedia("(display-mode: window-controls-overlay)").matches) return true;
      }
    } catch (error) {
      /* matchMedia can throw in unusual environments */
    }
    return Boolean(nav && nav.standalone === true);
  }

  function isBot(ua) {
    return BOT_RE.test(String(ua || ""));
  }

  function queryParams(search) {
    try {
      return new URLSearchParams(search || "");
    } catch (error) {
      return new URLSearchParams();
    }
  }

  function hashParams(hash) {
    var text = String(hash || "");
    if (text.charAt(0) === "#") text = text.slice(1);
    if (!text || text.charAt(0) === "/" || text.indexOf("=") === -1) return new URLSearchParams();
    try {
      return new URLSearchParams(text);
    } catch (error) {
      return new URLSearchParams();
    }
  }

  function hasNamedParam(params, names) {
    for (var i = 0; i < names.length; i += 1) {
      if (params.has(names[i])) return true;
    }
    return false;
  }

  function licenceKeyParam(params) {
    var names = ["licence", "licence_key", "key"];
    for (var i = 0; i < names.length; i += 1) {
      var value = params.get(names[i]);
      if (value && String(value).trim()) return true;
    }
    return false;
  }

  function oauthSessionReturn(session) {
    if (!session) return false;
    try {
      return Boolean(
        session.getItem("class-record-google-pending")
        || session.getItem("class-record-google-error")
        || session.getItem("class-record-google-return")
        || session.getItem("class-record-google-access")
      );
    } catch (error) {
      return false;
    }
  }

  function isReturnVisit(search, hash, session) {
    var query = queryParams(search);
    var fragment = hashParams(hash);
    if (hasNamedParam(query, RETURN_PARAMS) || hasNamedParam(fragment, RETURN_PARAMS)) return true;
    if (licenceKeyParam(query) || licenceKeyParam(fragment)) return true;
    return oauthSessionReturn(session);
  }

  function optOut(search) {
    var query = queryParams(search);
    return query.get("app") === "1" || query.has("app");
  }

  function wantsFrench(storage, nav) {
    try {
      if (storage && storage.getItem(LANG_KEY) === "fr") return true;
    } catch (error) {
      /* language lookup must not force a redirect */
    }
    var list = [];
    if (nav && nav.languages && nav.languages.length) {
      for (var i = 0; i < nav.languages.length; i += 1) list.push(nav.languages[i]);
    } else if (nav && nav.language) {
      list.push(nav.language);
    }
    for (var j = 0; j < list.length; j += 1) {
      if (String(list[j] || "").toLowerCase().indexOf("fr") === 0) return true;
    }
    return false;
  }

  function featuresPath(storage, nav) {
    return wantsFrench(storage, nav) ? "/fonctionnalites" : "/features";
  }

  function decide(env) {
    env = env || {};
    var pathname = env.pathname || "/";
    if (!isAppRoot(pathname)) return { redirect: false, mark: false, reason: "not-root" };

    var storage = readStorage(env.localStorage);
    if (!storage) return { redirect: false, mark: false, reason: "storage-unavailable" };

    try {
      if (optOut(env.search)) {
        markVisited(storage);
        return { redirect: false, mark: true, reason: "opt-out" };
      }
      if (isReturnVisit(env.search, env.hash, env.sessionStorage)) {
        markVisited(storage);
        return { redirect: false, mark: true, reason: "return" };
      }
      if (flagSet(storage)) return { redirect: false, mark: false, reason: "flag" };
      if (classDataPresent(storage) || otherGatherDataPresent(storage)) {
        return { redirect: false, mark: false, reason: "data" };
      }
      if (licencePresent(storage)) return { redirect: false, mark: false, reason: "licence" };
      if (isStandalone(env.navigator, env.matchMedia)) {
        return { redirect: false, mark: false, reason: "standalone" };
      }
      if (isBot(env.navigator && env.navigator.userAgent)) {
        return { redirect: false, mark: false, reason: "bot" };
      }
      return {
        redirect: true,
        mark: false,
        reason: "new-visitor",
        target: featuresPath(storage, env.navigator),
      };
    } catch (error) {
      return { redirect: false, mark: false, reason: "error" };
    }
  }

  function run() {
    var result = decide({
      pathname: root.location && root.location.pathname,
      search: root.location && root.location.search,
      hash: root.location && root.location.hash,
      localStorage: root.localStorage,
      sessionStorage: root.sessionStorage,
      navigator: root.navigator,
      matchMedia: root.matchMedia ? root.matchMedia.bind(root) : null,
    });
    if (!result.redirect) return result;
    root.__gatherVisitRedirect = true;
    try {
      root.document.documentElement.classList.add("gather-visit-redirect");
    } catch (error) {
      /* ignore */
    }
    root.location.replace(result.target);
    return result;
  }

  root.GatherVisit = {
    FLAG: FLAG,
    decide: decide,
    markVisited: function () {
      try {
        return markVisited(root.localStorage);
      } catch (error) {
        return false;
      }
    },
    featuresPath: function () {
      try {
        return featuresPath(readStorage(root.localStorage), root.navigator);
      } catch (error) {
        return "/features";
      }
    },
    run: run,
  };

  if (root.document && root.location) run();
})(typeof window !== "undefined" ? window : globalThis);
