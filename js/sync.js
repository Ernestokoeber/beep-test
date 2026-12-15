window.BT = window.BT || {};

BT.sync = (function() {
  const VERSION_KEY = 'beeptest_workspace_version';
  const IDENTITY_KEY = 'courthub_live_identity';
  const OWNER_KEY = 'courthub_workspace_team';
  const REFRESH_INTERVAL_MS = 30_000;
  async function tokenFingerprint(token) {
    if(!token)return null;
    if(!crypto.subtle)return undefined;
    const digest=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(token));
    return Array.from(new Uint8Array(digest),n=>n.toString(16).padStart(2,'0')).join('');
  }
  async function rememberIdentity() { try {
    const fingerprint=await tokenFingerprint(sessionToken);
    if(fingerprint!==undefined)localStorage.setItem(IDENTITY_KEY,JSON.stringify({user,fingerprint}));
  } catch {} }
  function workspaceOwner(account) {
    const team = account?.organization?.id;
    return account?.role === 'player' && team ? `player:${account.id}:${team}` : team;
  }
  // A saved image alone is not enough for a cold start in the hall.
  async function offlineIdentityReady() {
    try {
      const epoch = sessionEpoch;
      const fingerprint = await tokenFingerprint(sessionToken);
      const saved = JSON.parse(localStorage.getItem(IDENTITY_KEY) || 'null');
      return !!fingerprint && current(epoch) && !!user && saved?.fingerprint === fingerprint &&
        saved.user?.id === user.id && saved.user?.role === user.role &&
        saved.user?.organization?.id === user.organization?.id &&
        localStorage.getItem(OWNER_KEY) === workspaceOwner(user);
    } catch { return false; }
  }
  async function activateTeam(nextUser) {
    const next = workspaceOwner(nextUser);
    if (!next) return;
    // Preserve the old team's cache, but never upload it into a newly signed-in team.
    const previous = localStorage.getItem(OWNER_KEY);
    if (previous !== next && (previous || nextUser.role === 'player')) {
      if (previous) {
        if (BT.storage.cacheWorkspace) await BT.storage.cacheWorkspace(previous, BT.storage.load());
        else localStorage.setItem('courthub_team_cache:' + previous, JSON.stringify(BT.storage.load()));
      }
      const cached = BT.storage.getCachedWorkspace
        ? await BT.storage.getCachedWorkspace(next)
        : JSON.parse(localStorage.getItem('courthub_team_cache:' + next) || '{"games":[]}');
      await BT.storage.save(cached || { games: [] }, { fromSync: true, preserveTimestamp: true, trainingBase:null });
      storeVersion(0);
    }
    localStorage.setItem(OWNER_KEY, next);
  }
  let user = null;
  let cachedIdentity = false;
  let sessionToken = BT.api.getToken();
  let version = (() => {
    try { return Number.parseInt(localStorage.getItem(VERSION_KEY) || '0', 10) || 0; }
    catch { return 0; }
  })();
  let timer = null;
  let pushWorker = null;
  let reconcileWorker = null;
  let pushRequested = false;
  let sessionEpoch = 0;
  let hasRemoteSnapshot = false;
  let remoteDataTimestamp = 0;
  let applying = false;
  let status = 'guest';
  let lastSyncAt = null;
  let lastCheckedAt = null;
  let lastError = null;
  function accountCurrent() {
    try {const owner=localStorage.getItem(OWNER_KEY);return BT.api.getToken()===sessionToken&&(!user?.organization?.id||!owner||owner===workspaceOwner(user));}
    catch {return false;}
  }
  function invalidateOtherTab() {
    cachedIdentity = false;
    hasRemoteSnapshot = false;
    sessionEpoch++;clearTimeout(timer);timer=null;pushRequested=false;user=null;version=0;
    status='guest';lastError='Konto wurde in einem anderen Tab geändert. Bitte diese Ansicht neu laden.';emit();
  }
  function current(epoch) {
    if(epoch!==sessionEpoch)return false;
    if(user&&!accountCurrent()){invalidateOtherTab();return false;}
    return true;
  }

  function emit() {
    window.dispatchEvent(new CustomEvent('bt-sync-change', { detail: getState() }));
  }

  function setStatus(next, error) {
    status = next;
    lastError = error || null;
    emit();
  }

  function getState() {
    if(user&&!accountCurrent())invalidateOtherTab();
    return { user, identitySource: user ? (cachedIdentity ? 'cache' : 'server') : null, version, status, lastSyncAt, lastCheckedAt, lastError, sessionEpoch };
  }

  function liveScope() { return { organizationId: user?.organization?.id, actorId: user?.id, sessionEpoch }; }
  async function liveBridge() { return BT.loadLive && user?.organization?.id ? (await BT.loadLive()).bridge : null; }

  function isApplying() { return applying; }

  function hasTeamData(data) {
    if (!data || typeof data !== 'object') return false;
    return ['players', 'sessions', 'trainings', 'games', 'opponents', 'tableDuties', 'jerseyDuties', 'notes', 'freethrows', 'drills', 'templates', 'phases', 'tactics', 'developmentFindings', 'developmentImportReceipts']
      .some((key) => Array.isArray(data[key]) && data[key].length > 0);
  }

  function cleanForSync(data) {
    const copy = JSON.parse(JSON.stringify(data || {}));
    copy.settings = copy.settings || {};
    delete copy.settings.geminiApiKey;
    delete copy._trainingBase;
    return copy;
  }

  function timestamp(data) {
    const value = data && data.meta && data.meta.updatedAt;
    const parsed = value ? Date.parse(value) : 0;
    return Number.isFinite(parsed) ? parsed : 0;
  }

  function storeVersion(next) {
    version = Number(next || 0);
    try { localStorage.setItem(VERSION_KEY, String(version)); } catch { /* Offline-Speicher blockiert. */ }
  }

  function baseFor(data,nextVersion) {
    if (!BT.trainingMerge || !user?.organization?.id) return null;
    return {...BT.trainingMerge.part(data),team:user.organization.id,version:Number(nextVersion),trainingOnly:true};
  }
  function savedBase() {
    const saved=BT.storage.trainingBase?.();
    return saved && saved.team===user?.organization?.id ? saved : null;
  }
  function trainingPending() {
    const m=BT.trainingMerge, saved=m && savedBase();
    return !!saved && !m.equal(m.part(saved),m.part(BT.storage.load()));
  }

  // A workspace poll can finish while a newer local edit still awaits its PUT.
  // Compare this training and its decisions with the acknowledged snapshot.
  function trainingStatus(id) {
    const state=getState();
    if (!state.user || !['admin','coach','assistant'].includes(state.user.role))
      return {state,confirmed:false,open:[]};
    const data=BT.storage.load(), base=savedBase();
    const select=source=>({
      training:source?.trainings?.find(t=>t.id===id),
      reviews:(source?.trainingReviews || []).filter(r=>r.trainingId===id)
    });
    const local=select(data);
    const confirmed=!!(base && local.training && BT.trainingMerge?.equal(local,select(base)));
    return {state,confirmed,open:local.reviews.filter(r=>!r.resolved),data};
  }

  // Both the reconnect GET and a racing PUT (409) use this exact path.
  // Reread after asynchronous work so typing during a fetch is included.
  async function integrateTraining(remote,epoch,bridge,conflict=false) {
    const m=BT.trainingMerge;
    const scope=liveScope(), server=remote.data;
    const original=BT.storage.load();
    // When only a training was edited here, its timestamp must not undo
    // unrelated changes to the roster, schedule or games on another device.
    const trainingOnly=savedBase()?.trainingOnly && trainingPending();
    const useLocal=hasTeamData(original) && (!hasTeamData(server) || (!trainingOnly && timestamp(original)>timestamp(server)));
    let target=useLocal ? original : server;
    if (bridge) target=useLocal ? await bridge.mergeAccepted(original,server,scope) :
      await bridge.beforeApply(server,scope);
    if (!current(epoch) || (hasRemoteSnapshot && version>Number(remote.version))) return false;
    const local=BT.storage.load();
    const saved=savedBase();
    // On the first update from a legacy client there may be no common
    // ancestor. Keep both versions conservatively when the revisions differ.
    const base=saved || (version>0 && version===Number(remote.version) && hasTeamData(local) ? server : {});
    if (timestamp(local)>timestamp(original) && !saved?.trainingOnly) target={...local,games:target.games};
    if (conflict && BT.developmentCore?.mergeDevelopmentWorkspace) {
      const merged=BT.developmentCore.mergeDevelopmentWorkspace(local,server);
      target={...target,developmentFindings:merged.developmentFindings,developmentImportReceipts:merged.developmentImportReceipts};
    }
    const merged=m.merge(base,local,server,target);
    const dirty=!m.equal(m.part(merged),m.part(server));
    const changed=!m.equal(m.part(merged),m.part(local)) || !useLocal && !m.equal(server,original);
    if (dirty) merged.meta={...merged.meta,updatedAt:new Date().toISOString()};
    if (changed || dirty || !saved || saved.version!==Number(remote.version) || conflict) {
      const checkpoint=baseFor(server,remote.version);
      if (checkpoint && useLocal) checkpoint.trainingOnly=false;
      await BT.storage.save(merged,{fromSync:true,preserveTimestamp:true,trainingBase:checkpoint});
    }
    if (!current(epoch)) return false;
    storeVersion(remote.version);
    remoteDataTimestamp=timestamp(server);
    hasRemoteSnapshot=true;
    if (changed && !BT.games?.isLiveOpen?.()) window.dispatchEvent(new Event('hashchange'));
    if ((merged.trainingReviews || []).some(r=>!r.resolved && !local.trainingReviews?.some(x=>x.id===r.id))) {
      BT.util.toast('Abweichende Trainingseinträge gesichert. Im Live-Modus oder unter Konto & Synchronisierung prüfen.');
    }
    return dirty || useLocal || timestamp(local)>timestamp(original);
  }

  async function applyRemote(data, nextVersion) {
    const epoch = sessionEpoch, scope = liveScope(), bridge = await liveBridge();
    const protectedData = bridge && user?.role !== 'viewer' ? await bridge.beforeApply(data, scope) : data;
    if (!current(epoch)) return;
    applying = true;
    try {
      await BT.storage.save(protectedData, { fromSync: true, preserveTimestamp: true,trainingBase:baseFor(data,nextVersion) });
      storeVersion(nextVersion);
      remoteDataTimestamp = timestamp(data);
    } finally {
      applying = false;
    }
    if (!BT.games?.isLiveOpen?.()) window.dispatchEvent(new Event('hashchange'));
  }

  async function pushLatest(epoch) {
    if (!user || !current(epoch)) return;
    await BT.storage.flush?.();
    if (!current(epoch)) return;
    setStatus('syncing');

    let conflicts = 0;
    while (user && current(epoch)) {
      // Immer den aktuellsten lokalen Stand lesen. Ein älterer Snapshot darf
      // nach einer langsamen Serverantwort keine neuere Board-Bewegung ersetzen.
      let cleaned = cleanForSync(BT.storage.load());
      const expectedVersion = savedBase()?.version ?? version;
      try {
        const scope = liveScope(), bridge = await liveBridge();
        const prepared = bridge ? await bridge.beforeSend(cleaned, scope) : { data: cleaned, receipt: [] };
        if (!current(epoch)) return;
        cleaned = prepared.data;
        const result = await BT.api.saveWorkspace(cleaned, expectedVersion);
        if (!current(epoch)) return;
        if((bridge && result.data) || BT.trainingMerge){
          const server=result.data || cleaned;
          const accepted=bridge ? await bridge.mergeAccepted(BT.storage.load(),server,scope) : BT.storage.load();
          if(!current(epoch))return;
          if (BT.trainingMerge) {
            const latest=BT.storage.load();
            Object.assign(accepted,BT.trainingMerge.part(latest));
            if (!BT.trainingMerge.equal(BT.trainingMerge.part(latest),BT.trainingMerge.part(cleaned))) pushRequested=true;
          }
          await BT.storage.save(accepted,{fromSync:true,preserveTimestamp:true,trainingBase:baseFor(server,result.version)});
        }
        if (bridge) await bridge.ack(prepared.receipt, scope);
        if (!current(epoch)) return;
        storeVersion(result.version);
        remoteDataTimestamp = timestamp(result.data || cleaned);
        lastSyncAt = result.updatedAt || new Date().toISOString();
        const pending = pushRequested || (bridge && await bridge.hasPending(scope));
        if (!current(epoch)) return;
        setStatus(pending ? 'pending' : 'synced');
        return;
      } catch (error) {
        if (!current(epoch)) return;
        if (error.status === 409 && error.data && error.data.conflict) {
          if (++conflicts >= 3) { setStatus('error', 'Wiederholter Datenkonflikt. Live-Aktionen bleiben lokal gesichert.'); return; }
          const remote = error.data.conflict;
          if (BT.trainingMerge) {
            await integrateTraining(remote,epoch,await liveBridge(),true);
            if (!current(epoch)) return;
            continue;
          }
          const latestLocal = cleanForSync(BT.storage.load());
          const mergedDevelopment = BT.developmentCore?.mergeDevelopmentWorkspace
            ? BT.developmentCore.mergeDevelopmentWorkspace(latestLocal, remote.data)
            : {
                developmentFindings: latestLocal.developmentFindings || remote.data?.developmentFindings || [],
                developmentImportReceipts: latestLocal.developmentImportReceipts || remote.data?.developmentImportReceipts || []
              };
          latestLocal.developmentFindings = mergedDevelopment.developmentFindings;
          latestLocal.developmentImportReceipts = mergedDevelopment.developmentImportReceipts;
          remote.data = Object.assign({}, remote.data, {
            developmentFindings: mergedDevelopment.developmentFindings,
            developmentImportReceipts: mergedDevelopment.developmentImportReceipts
          });
          storeVersion(remote.version);
          const bridge = await liveBridge();
          if (!current(epoch)) return;
          if (bridge && (await bridge.hasPending(liveScope()))) {
            const merged = await bridge.beforeApply(remote.data, liveScope());
            if (!current(epoch)) return;
            await BT.storage.save(merged, { fromSync: true, preserveTimestamp: true });
            continue;
          }

          if (timestamp(latestLocal) >= timestamp(remote.data)) {
            // Der lokale Stand ist während der laufenden Anfrage weitergelaufen.
            // Er enthält bereits alle bis hierhin vorgemerkten Schreibvorgänge.
            clearTimeout(timer);
            timer = null;
            pushRequested = false;
            await BT.storage.save(latestLocal, { fromSync: true, preserveTimestamp: true });
            continue;
          }

          // Nur ein wirklich neuerer Serverstand darf lokale Daten ersetzen.
          clearTimeout(timer);
          timer = null;
          pushRequested = false;
          await applyRemote(remote.data, remote.version);
          if (!current(epoch)) return;
          lastSyncAt = remote.updatedAt || new Date().toISOString();
          setStatus('synced');
          BT.util.toast('Aktuellere Teamdaten wurden synchronisiert.');
          return;
        }
        setStatus(error.status === 0 ? 'offline' : 'error', error.message);
        return;
      }
    }
  }

  async function drainPushes(epoch) {
    try {
      while (pushRequested && user && current(epoch)) {
        pushRequested = false;
        await pushLatest(epoch);
      }
    } catch (error) {
      if (current(epoch)) setStatus('error', error.message);
    } finally {
      pushWorker = null;
      // Falls während eines Accountwechsels oder direkt am Ende der letzten
      // Anfrage erneut gespeichert wurde, übernimmt ein neuer Worker den Rest.
      if (pushRequested && user) return push();
    }
  }

  function push() {
    if (cachedIdentity) return Promise.resolve();
    if (!user || !current(sessionEpoch) || user.role === 'viewer' || user.role === 'player') return Promise.resolve();
    pushRequested = true;
    if (!pushWorker) pushWorker = drainPushes(sessionEpoch);
    return pushWorker;
  }

  function queueSave(data) {
    if (!user || !current(sessionEpoch) || user.role === 'viewer' || user.role === 'player' || applying) return;
    if (cachedIdentity) {
      setStatus(navigator.onLine ? 'error' : 'offline', lastError || 'Lokal gespeichert. Die Trainersitzung muss vor dem Cloud-Abgleich erneut geprüft werden.');
      return;
    }
    clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      push();
    }, 900);
    setStatus(navigator.onLine ? 'pending' : 'offline');
  }

  async function reconcileLatest() {
    const epoch = sessionEpoch;
    if (pushWorker) await pushWorker;
    if (!current(epoch)) return;
    setStatus('syncing');
    if (user?.role === 'player') {
      await BT.individualTraining?.syncPending?.();
      if (!current(epoch)) return;
      lastCheckedAt = lastSyncAt = new Date().toISOString();
      setStatus('synced');
      return;
    }
    const requestedVersion = hasRemoteSnapshot && (!BT.trainingMerge || savedBase()?.version===version) ? version : undefined;
    const requestedRole = user?.role;
    const remote = await BT.api.getWorkspace(requestedVersion, hasRemoteSnapshot ? requestedRole : undefined);
    if (pushWorker) await pushWorker;
    if (!current(epoch)) return;
    lastCheckedAt = new Date().toISOString();
    // A concurrent PUT may already have accepted a newer local version.
    if (Number(remote.version) < version && hasRemoteSnapshot) return;
    if (remote.unchanged) {
      if (!hasRemoteSnapshot || remote.version !== requestedVersion || remote.role !== requestedRole) throw new Error('Ungültige Antwort beim Versionsabgleich.');
      const bridge = await liveBridge();
      if (!current(epoch)) return;
      const pending = bridge && await bridge.hasPending(liveScope());
      if (!current(epoch)) return;
      if (user?.role !== 'viewer' && (timestamp(BT.storage.load()) > remoteDataTimestamp || pending || trainingPending())) { await push(); return; }
      lastSyncAt = remote.updatedAt || new Date().toISOString();
      setStatus('synced');
      return;
    }
    if (remote.role && remote.role !== user?.role) {
      user = { ...user, role: remote.role };
      await rememberIdentity();
      if (!current(epoch)) return;
      emit();
    }
    if (user?.role === 'viewer' || requestedRole === 'viewer') {
      await applyRemote(remote.data, remote.version);
      hasRemoteSnapshot = true;
      if (!current(epoch)) return;
      lastSyncAt = remote.updatedAt || new Date().toISOString();
      setStatus('synced');
      return;
    }

    const bridge = await liveBridge();
    if(!current(epoch))return;
    if (BT.trainingMerge) {
      const needsUpload=await integrateTraining(remote,epoch,bridge);
      if (!current(epoch)) return;
      const pending=bridge && await bridge.hasPending(liveScope());
      if (!current(epoch)) return;
      if (needsUpload || pending || trainingPending()) { await push(); return; }
      lastSyncAt=remote.updatedAt || new Date().toISOString();
      setStatus('synced');
      return;
    }
    hasRemoteSnapshot = true;
    remoteDataTimestamp = timestamp(remote.data);
    let local = BT.storage.load();
    storeVersion(remote.version);
    if(bridge && timestamp(local)>=timestamp(remote.data)){
      local=await bridge.mergeAccepted(local,remote.data,liveScope());
      if(!current(epoch))return;
      await BT.storage.save(local,{fromSync:true,preserveTimestamp:true});
    }
    if (!hasTeamData(remote.data) && hasTeamData(local)) {
      await push();
      return;
    }
    if (hasTeamData(remote.data) && (!hasTeamData(local) || timestamp(remote.data) > timestamp(local))) {
      await applyRemote(remote.data, remote.version);
    } else if (hasTeamData(local) && timestamp(local) > timestamp(remote.data)) {
      await push();
      return;
    }
    if (!current(epoch)) return;
    const pending = bridge && await bridge.hasPending(liveScope());
    if (!current(epoch)) return;
    if (pending) { await push(); return; }
    lastSyncAt = remote.updatedAt || new Date().toISOString();
    setStatus('synced');
  }

  function reconcile() {
    if (reconcileWorker) return reconcileWorker;
    const pending = reconcileLatest();
    const tracked = pending.finally(() => {
      if (reconcileWorker === tracked) reconcileWorker = null;
    });
    reconcileWorker = tracked;
    return tracked;
  }

  async function setSession(result) {
    await pushCleanup;
    sessionEpoch += 1;
    hasRemoteSnapshot = false;
    remoteDataTimestamp = 0;
    clearTimeout(timer);
    timer = null;
    pushRequested = false;
    BT.api.setToken(result.token);
    sessionToken=BT.api.getToken();
    await activateTeam(result.user);
    user = result.user;
    cachedIdentity = false;
    lastCheckedAt = null;
    const epoch=sessionEpoch;await rememberIdentity();if(!current(epoch))return;
    emit();
    try { await reconcile(); }
    catch (error) {
      if (!current(epoch)) return;
      if (error.status === 401 || error.status === 403) { logout(); throw error; }
      setStatus(error.status === 0 ? 'offline' : 'error', error.message);
    }
  }

  async function login(email, password) {
    const result = await BT.api.login(email, password);
    await setSession(result);
    return result.user;
  }

  async function register(displayName, email, password, inviteCode, individualInviteToken) {
    const result = await BT.api.register(displayName, email, password, inviteCode, individualInviteToken);
    await setSession(result);
    return result.user;
  }

  let pushCleanup = Promise.resolve();
  async function revokeDevicePush(token) {
    if (!navigator.serviceWorker?.getRegistration) return;
    try {
      const registration = await navigator.serviceWorker.getRegistration();
      const subscription = await registration?.pushManager?.getSubscription();
      if (subscription) {
        // Revoke in the browser even when offline. Use the captured old token for
        // server cleanup; a new account must never authorize this deletion.
        await Promise.allSettled([
          subscription.unsubscribe(),
          token ? BT.api.removeIndividualPush?.(subscription.endpoint, token) : undefined
        ]);
      }
      for (const notification of await registration?.getNotifications?.() || []) notification.close();
    } catch { /* Local unsubscription and generic payloads protect offline logout. */ }
  }

  function logout() {
    pushCleanup = revokeDevicePush(BT.api.getToken());
    sessionEpoch += 1;
    hasRemoteSnapshot = false;
    remoteDataTimestamp = 0;
    clearTimeout(timer);
    timer = null;
    pushRequested = false;
    BT.api.setToken(null);
    sessionToken=null;
    try { localStorage.removeItem(IDENTITY_KEY); } catch {}
    try { localStorage.removeItem(VERSION_KEY); } catch { /* Offline-Speicher blockiert. */ }
    BT.individualTraining?.clearLocalData?.();
    BT.personalTraining?.clearLocalData?.();
    BT.drillSketches?.clearLocalData?.();
    user = null;
    cachedIdentity = false;
    version = 0;
    lastSyncAt = null;
    lastCheckedAt = null;
    setStatus('guest');
  }

  async function syncNow() {
    if (!user) throw new Error('Bitte zuerst anmelden.');
    if (cachedIdentity) return init();
    clearTimeout(timer);
    timer = null;
    const epoch=sessionEpoch;
    try { await reconcile(); }
    catch (error) {
      if (current(epoch)) setStatus(error.status===0?'offline':'error',error.message);
      throw error;
    }
  }

  async function init() {
    hasRemoteSnapshot = false;
    const epoch=sessionEpoch, token=BT.api.getToken();sessionToken=token;
    if (!BT.api.getToken()) {
      if (user) logout();
      else setStatus('guest');
      return;
    }
    try {
      const result = await BT.api.me();
      if(epoch!==sessionEpoch||BT.api.getToken()!==token)return;
      await activateTeam(result.user);
      user = result.user;
      cachedIdentity = false;
      await rememberIdentity();if(!current(epoch))return;
      emit();
      await reconcile();
    } catch (error) {
      if(epoch!==sessionEpoch||BT.api.getToken()!==token)return;
      if (error.status === 401 || error.status === 403) logout();
      else {
        const cacheAllowed = error.status === 0 || (error.status === 503 && error.code === 'DATABASE_QUOTA_EXCEEDED');
        if (cacheAllowed && !user) {
          try {
            const saved=JSON.parse(localStorage.getItem(IDENTITY_KEY)||'null');
            const fingerprint=await tokenFingerprint(token);
            if(epoch!==sessionEpoch||BT.api.getToken()!==token)return;
            const owner=localStorage.getItem(OWNER_KEY),savedUser=saved?.user;
            if(saved?.fingerprint===fingerprint&&fingerprint!==undefined&&token&&typeof savedUser?.id==='string'&&typeof savedUser.organization?.id==='string'&&
                ['admin','coach','assistant','viewer','player'].includes(savedUser.role)&&
                owner===workspaceOwner(savedUser))user=savedUser;
          } catch {}
        }
        if (cacheAllowed && user) cachedIdentity = true;
        setStatus(error.status === 0 ? 'offline' : 'error', error.message);
      }
    }
  }

  window.addEventListener('online', () => {
    if (user) (cachedIdentity ? init() : reconcile()).catch((error) => setStatus('error', error.message));
  });
  function refreshWhenActive() {
    if (!user || !navigator.onLine || document.visibilityState === 'hidden') return;
    (cachedIdentity ? init() : reconcile()).catch((error) => setStatus('error', error.message));
  }
  window.addEventListener('focus', refreshWhenActive);
  document.addEventListener('visibilitychange', refreshWhenActive);
  setInterval(refreshWhenActive, REFRESH_INTERVAL_MS);
  window.addEventListener('storage',()=>{if(user&&!accountCurrent())invalidateOtherTab();});
  window.addEventListener('offline', () => {
    if (user) setStatus('offline');
  });

  async function deleteLiveGame(id) {
    if (!user || user.role === 'viewer' || !navigator.onLine) throw new Error('Live-Spiele nur online mit Schreibrecht löschen.');
    const epoch = sessionEpoch, scope = liveScope();
    await syncNow();
    if (!current(epoch) || status !== 'synced') throw new Error('Zuerst alle Änderungen synchronisieren.');
    const bridge = await liveBridge();
    if (bridge && await bridge.hasPending(scope)) throw new Error('Ungesicherte Live-Aktionen zuerst synchronisieren.');
    const remote = await BT.api.getWorkspace();
    if (!current(epoch)) return;
    remote.data.games = (remote.data.games || []).filter(g => g.id !== id);
    const result = await BT.api.saveWorkspace(cleanForSync(remote.data), remote.version, [id]);
    if (!current(epoch)) return;
    if (BT.trainingMerge) {
      const accepted={...remote,data:result.data || remote.data,version:result.version};
      const latest=BT.storage.load();
      const merged=BT.trainingMerge.merge(savedBase() || {},latest,accepted.data,accepted.data);
      await BT.storage.save(merged,{fromSync:true,preserveTimestamp:true,trainingBase:baseFor(accepted.data,result.version)});
      storeVersion(result.version);
      if (trainingPending()) await push();
    } else await applyRemote(remote.data, result.version);
  }
  return { init, login, register, logout, syncNow, queueSave, isApplying, getState, deleteLiveGame, offlineIdentityReady, trainingStatus };
})();
