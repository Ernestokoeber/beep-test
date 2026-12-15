window.BT = window.BT || {};

BT.drillSketches = (() => {
  const max = 6;
  const valid = id => typeof id === 'string' && /^[a-f0-9]{64}$/.test(id);
  const ids = list => Array.isArray(list) ? [...new Set(list.filter(valid))].slice(0,max) : [];
  const scope = () => {
    const s = BT.sync?.getState?.();
    return JSON.stringify([s?.user?.organization?.id,s?.user?.id,s?.user?.role,s?.sessionEpoch]);
  };
  const button = (label, action, cls='btn small') => {
    const b = document.createElement('button');
    b.type = 'button'; b.className = cls; b.textContent = label;
    b.addEventListener('click',action);
    return b;
  };

  // Keep the private, immutable JPEGs out of both the public app shell and
  // workspace sync. Only the same signed-in session can decrypt a saved image.
  const bucket = 'bt-private-drill-images-v1';
  const pending = new Map();
  const toBytes = value => new TextEncoder().encode(value);
  const jpegUrl = data => 'data:image/jpeg;base64,'+data;
  const currentUser = () => BT.sync?.getState?.().user;
  const permitted = user => user?.id && user.organization?.id &&
    ['admin','coach','assistant','viewer'].includes(user.role);

  async function vault(id) {
    const user = currentUser(), token = BT.api.getToken();
    if (!permitted(user) || !token || !window.caches || !crypto.subtle) return null;
    const material = JSON.stringify([bucket,user.organization.id,user.id,user.role,token]);
    const digest = await crypto.subtle.digest('SHA-256',toBytes(material));
    const key = await crypto.subtle.importKey('raw',digest,'AES-GCM',false,['encrypt','decrypt']);
    const cache = await caches.open(bucket);
    const url = new URL('/_local/sketch/'+id, location.origin).href;
    const algorithm = iv => ({name:'AES-GCM',iv,additionalData:toBytes(id)});
    async function read() {
      const response = await cache.match(url);
      if (!response) return null;
      const bytes = new Uint8Array(await response.arrayBuffer());
      const plain = await crypto.subtle.decrypt(algorithm(bytes.subarray(0,12)),key,bytes.subarray(12));
      return new TextDecoder().decode(plain);
    }
    async function write(data) {
      const iv = crypto.getRandomValues(new Uint8Array(12));
      const sealed = await crypto.subtle.encrypt(algorithm(iv),key,toBytes(data));
      await cache.put(url,new Response(new Blob([iv,sealed])));
      return (await read()) === data;
    }
    return {read,write};
  }

  async function clearLocalData() {
    pending.clear();
    try { await caches.delete(bucket); } catch { /* No device storage. */ }
  }

  async function decoded(data) {
    const image = new Image();
    image.src = jpegUrl(data);
    await image.decode();
    return data;
  }

  async function loadImage(id, active) {
    const store = await vault(id).catch(()=>null);
    const cached = store && await store.read().then(data=>data && decoded(data)).catch(()=>null);
    if (active !== scope()) throw Error('Konto gewechselt.');
    if (cached) return {data:cached,saved:true};
    const {image} = await BT.api.getDrillSketch(id);
    await decoded(image);
    if (active !== scope()) throw Error('Konto gewechselt.');
    // A blocked or full cache must never prevent viewing the online image.
    const saved = store && await store.write(image).catch(()=>false);
    return {data:image,saved};
  }

  function fetchImage(id) {
    const active = scope(), key = active+id;
    if (!pending.has(key)) {
      pending.set(key,loadImage(id,active).finally(()=>pending.delete(key)));
    }
    return pending.get(key);
  }

  const refreshers = new WeakMap();
  function refresh() {
    for (const el of document.querySelectorAll('.ds-offline,.ds-retry')) refreshers.get(el)?.();
  }
  window.addEventListener('online',refresh);
  navigator.serviceWorker?.addEventListener('controllerchange',refresh);
  window.addEventListener('bt-sync-change',()=>{
    const active = scope();
    for (const el of document.querySelectorAll('[data-ds-owner]')) {
      if (el.dataset.dsOwner !== active) el.remove();
    }
  });

  function prepare(anchor, drills = []) {
    const all = [...new Set(drills.flatMap(d=>ids(d.sketchIds)))];
    if (!anchor || !all.length || !permitted(currentUser())) return;
    const active = scope();
    const panel = document.createElement('div');
    panel.className = 'ds-offline';
    panel.dataset.dsOwner = active;
    const status = document.createElement('span');
    status.setAttribute('role','status');
    const retry = button('Erneut prüfen',run);
    retry.dataset.sketchView = '';
    panel.append(status,retry);
    anchor.after(panel);
    const live = () => panel.isConnected && active === scope();
    let running = false, rerun = false;
    async function run() {
      if (!live()) return;
      if (running) { rerun=true; return; }
      running=true;
      retry.hidden=true;
      panel.dataset.state='loading';
      let next=0, saved=0, failed=0, checked=0;
      status.textContent='Skizzen für die Halle vorbereiten …';
      async function worker() {
        while (live() && next<all.length) {
          const id=all[next++];
          try { if ((await fetchImage(id)).saved) saved++; }
          catch { failed++; }
          status.textContent='Skizzen prüfen … '+(++checked)+' von '+all.length;
        }
      }
      await Promise.all([worker(),worker(),worker()]);
      if (!live()) return;
      const count = saved+' von '+all.length+' Skizzen';
      let problem='';
      if (failed) problem='Bitte mit Internet erneut prüfen.';
      else if (saved<all.length) problem='Bitte freien Speicher und Website-Daten prüfen.';
      else if (!navigator.serviceWorker?.controller) problem='CourtHub bitte online neu öffnen, um die App offline zu nutzen.';
      else if (!await BT.sync.offlineIdentityReady()) problem='Bitte die Anmeldung online prüfen.';
      else {
        try { await BT.storage.flush(); }
        catch { problem='Der Trainingsplan konnte nicht lokal gespeichert werden.'; }
      }
      if (!live()) return;
      panel.dataset.state=problem?'incomplete':'ready';
      status.textContent=problem ? count+' gespeichert. '+problem : '✓ '+count+' auf diesem Gerät offline verfügbar.';
      // A retry from the live status also repairs a failed current preview.
      if (!problem) {
        for (const el of anchor.querySelectorAll('.ds-retry')) refreshers.get(el)?.();
      }
      retry.hidden=!problem;
      running=false;
      if (rerun) { rerun=false; run(); }
    }
    refreshers.set(panel,run);
    run();
  }

  async function encode(file) {
    if (!['image/jpeg','image/png','image/webp'].includes(file.type) || !file.size || file.size > 10 * 1024 * 1024)
      throw Error('Bitte PNG, JPG oder WebP mit höchstens 10 MB je Bild wählen.');
    const src = URL.createObjectURL(file);
    try {
      const img = new Image();
      img.src = src;
      try { await img.decode(); } catch { throw Error('Bild konnte nicht geöffnet werden.'); }
      const canvas = document.createElement('canvas');
      const ctx = canvas.getContext('2d');
      for (const limit of [1800,1400,1024]) {
        const scale = Math.min(1,limit/Math.max(img.naturalWidth,img.naturalHeight));
        canvas.width = Math.max(1,Math.round(img.naturalWidth*scale));
        canvas.height = Math.max(1,Math.round(img.naturalHeight*scale));
        ctx.fillStyle = '#fff';
        ctx.fillRect(0,0,canvas.width,canvas.height);
        ctx.drawImage(img,0,0,canvas.width,canvas.height);
        const data = canvas.toDataURL('image/jpeg',0.91);
        if (data.startsWith('data:image/jpeg;base64,') && data.length <= 1048576) return data.split(',')[1];
      }
      throw Error('Bild zu groß. Bitte einen kleineren Ausschnitt wählen.');
    } finally { URL.revokeObjectURL(src); }
  }

  function expand(image) {
    const dialog = document.createElement('dialog');
    dialog.className = 'ds-dialog';
    dialog.dataset.dsOwner = scope();
    dialog.setAttribute('aria-label',image.alt);
    const close = button('Schließen',()=>dialog.close());
    dialog.append(close,image.cloneNode());
    dialog.addEventListener('close',()=>dialog.remove(),{once:true});
    dialog.addEventListener('click',e=>{if(e.target===dialog)dialog.close();});
    document.body.append(dialog);
    dialog.showModal();
  }

  function mount(host, list, onChange, onBusy) {
    const active = scope();
    const editable = !!onChange;
    const items = ids(list);
    const key = JSON.stringify([active,items,editable]);
    if (host.dataset.sketchKey===key) return;
    host.dataset.sketchKey = key;
    host.replaceChildren();
    host.hidden = !editable && !items.length;
    if (host.hidden) return;
    const panel = document.createElement('section');
    panel.className = 'ds-panel';
    panel.dataset.dsOwner = active;
    const title = document.createElement('strong');
    const grid = document.createElement('div');
    grid.className = 'ds-grid';
    const status = document.createElement('small');
    status.setAttribute('role','status');
    const input = document.createElement('input');
    input.type='file'; input.multiple=true; input.accept='image/png,image/jpeg,image/webp'; input.hidden=true;
    const choose = button('＋ Skizzen hochladen',()=>input.click());
    const live = () => panel.isConnected && scope()===active;
    let busy = false;
    const local = new Map();

    function draw() {
      title.textContent = 'Skizzen' + (editable ? ' · '+items.length+' / '+max : '');
      grid.replaceChildren();
      choose.disabled = busy || items.length>=max;
      for (const [i,id] of items.entries()) {
        const label = 'Skizze '+String.fromCharCode(65+i);
        const card = document.createElement('div');
        const image = new Image();
        image.alt=label;
        const preview = button('Lädt …',()=>expand(image),'ds-preview');
        preview.dataset.sketchView='';
        preview.setAttribute('aria-label',label+' vergrößern');
        preview.disabled=true;
        const caption = document.createElement('span');
        caption.textContent=label;
        card.append(preview,caption);
        if (editable) {
          const remove = button('Entfernen',()=>{
            if (busy || !live() || !confirm(label+' aus dieser Übung entfernen?')) return;
            items.splice(i,1);
            onChange([...items]); draw();
            status.textContent='Zuordnung entfernt.';
          },'ds-remove');
          remove.disabled=busy;
          remove.setAttribute('aria-label',label+' entfernen');
          card.append(remove);
        }
        grid.append(card);
        async function load() {
          try {
            const data = local.get(id) || (await fetchImage(id)).data;
            if (!live() || !card.isConnected) return;
            image.src = jpegUrl(data);
            await image.decode();
            if (!live() || !card.isConnected) return;
            local.set(id,data);
            preview.replaceChildren(image); preview.disabled=false;
          } catch {
            if (!live() || !card.isConnected) return;
            const again=()=>{if (live() && retry.isConnected) {retry.replaceWith(preview);load();}};
            const retry=button('Erneut laden',again);
            retry.classList.add('ds-retry');
            refreshers.set(retry,again);
            retry.dataset.sketchView='';
            preview.replaceWith(retry);
          }
        }
        load();
      }
    }

    panel.append(title,grid);
    if (editable) {
      const hint=document.createElement('small');
      hint.textContent='PNG, JPG oder WebP bis 10 MB. Auswahl lädt die Bilder in den Teambereich hoch.';
      panel.append(input,choose,hint,status);
      input.onchange=async()=>{
        const files=Array.from(input.files);
        input.value='';
        if (!live() || busy || !files.length) return;
        if (items.length+files.length>max) {status.textContent='Noch Platz für '+(max-items.length)+' Skizzen.';return;}
        busy=true; choose.disabled=true; onBusy?.(true);
        let added=0;
        try {
          for (const [i,file] of files.entries()) {
            status.textContent='Lade Bild '+(i+1)+' von '+files.length+' …';
            const image=await encode(file);
            if (!live()) return;
            const {id}=await BT.api.putDrillSketch(image);
            if (!live()) return;
            if (!valid(id)) throw Error('Upload nicht bestätigt.');
            if (items.includes(id)) continue;
            local.set(id,image); items.push(id); added++;
            onChange([...items]);
          }
          status.textContent=added===0 ? 'Bereits vorhanden.' : 'Neu hochgeladen: '+added+'.';
        } catch (error) {
          status.textContent='Upload gestoppt. '+(error.status===0 ? 'Bitte Verbindung prüfen und erneut versuchen.' : error.message);
        } finally {
          busy=false;
          if (live()) {onBusy?.(false);draw();}
        }
      };
    }
    host.append(panel);
    draw();
  }
  function label(list) {
    const count = ids(list).length;
    return count ? ' · '+count+(count===1?' Skizze':' Skizzen') : '';
  }
  return {mount,label,prepare,clearLocalData};
})();
