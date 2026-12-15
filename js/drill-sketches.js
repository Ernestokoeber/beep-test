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
            const data = local.get(id) || (await BT.api.getDrillSketch(id)).image;
            if (!live() || !card.isConnected) return;
            image.src = 'data:image/jpeg;base64,'+data;
            await image.decode();
            if (!live() || !card.isConnected) return;
            local.set(id,data);
            preview.replaceChildren(image); preview.disabled=false;
          } catch {
            if (!live() || !card.isConnected) return;
            const retry=button('Erneut laden',()=>{retry.replaceWith(preview);load();});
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
  return {mount,label};
})();
