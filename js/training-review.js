window.BT = window.BT || {};

BT.trainingReview = (() => {
  const merge=BT.trainingMerge;
  const labels={attendance:'Anwesenheit',entries:'Würfe',freethrows:'Freiwürfe',fitness:'Fitness',
    shots:'Feldwürfe',status:'Status',late:'Verspätet',sprints:'Sprints',times:'Zeiten',note:'Notiz',
    plan:'Plan',drills:'Übungen',blocks:'Übungen',shotMap:'Wurfkarte',rating:'Bewertung',
    liveSession:'Live-Verlauf',startTime:'Beginn',date:'Datum',endedAt:'Abschluss',minutes:'Minuten',
    present:'Anwesend',absent:'Abwesend',excused:'Entschuldigt',worked:'Gelungen',repeat:'Wiederholen',
    problem:'Problem',completed:'Abgeschlossen',active:'Aktiv',pending:'Ausstehend',skipped:'Übersprungen',true:'Ja',false:'Nein'};
  const label=x=>Object.hasOwn(labels,x)?labels[x]:String(x);
  const writable=()=>['coach','assistant','admin'].includes(BT.sync.getState().user?.role);
  function node(parent,tag,text) {
    const n=document.createElement(tag);
    if (text!==undefined) n.textContent=text;
    parent.append(n);
    return n;
  }
  function notice(root,id) {
    if (!writable()) return;
    const count=(BT.storage.load().trainingReviews || []).filter(r=>!r.resolved && (!id || r.trainingId===id)).length;
    if (!count) return;
    const link=node(root,'a',count===1?'1 Abweichung prüfen →':count+' Abweichungen prüfen →');
    link.className='tp-link';link.href='#/account';
  }
  function describe(row,data) {
    const t=data.trainings.find(x=>x.id===row.trainingId);
    return [BT.util.formatDate(row.date || t?.date),...row.path.map(step=>{
      if (typeof step==='string') return label(step);
      if (step.by==='playerId') return data.players.find(x=>x.id===step.key)?.name || step.key;
      if (step.by==='id') return t?.plan?.drills?.find(d=>d.id===step.key)?.name || step.key;
      return step.key;
    })].join(' · ');
  }
  function display(value) {
    if (value===undefined) return 'Gelöscht';
    if (value==null || value==='') return 'Kein Eintrag';
    if (typeof value!=='object') return label(value);
    if (value.made!=null && value.attempted!=null) return value.made+' von '+value.attempted;
    if (Array.isArray(value.blocks)) {
      const current=value.blocks[value.activeIndex];
      const title=value.status==='active' && current
        ? 'Block '+(value.activeIndex+1)+' · '+current.name+' · '+(current.runningSince?'Uhr läuft':'Uhr steht')
        : label(value.status);
      return [title,...value.blocks.map(b=>b.name+' · '+label(b.status)+' · '+
        Math.round(b.elapsedMs/1000)+' s gespeichert'+(b.runningSince?' · seit '+new Date(b.runningSince).toLocaleTimeString('de-DE'):'')+
        (b.note?' · '+b.note:''))].join('\n');
    }
    return JSON.stringify(value,(k,v)=>/token|secret|password|apiKey|scoreRevision/i.test(k)?undefined:v,2);
  }
  const snapshots=new WeakMap();
  const saving=new WeakSet();
  function render(root,options={}) {
    if (!root) return;
    const live=options.trainingId!=null;
    const data=writable()?(live?options.data:BT.storage.load()):null;
    const rows=(data?.trainingReviews || []).filter(r=>!live || r.trainingId===options.trainingId);
    if (!rows.length) {root.hidden=true;root.replaceChildren();snapshots.delete(root);return;}
    const snapshot=JSON.stringify([options.recent,rows.map(r=>[r,merge.locate(data,r)?.value,
      live && r.resolved && merge.canUndo(data,r)])]);
    if (snapshots.get(root)===snapshot) return;
    snapshots.set(root,snapshot);
    const expanded=root.querySelector('details')?.open;
    root.replaceChildren();root.hidden=false;
    const count=rows.filter(r=>!r.resolved).length;
    if (count || !live) node(root,'h3',live?(count===1?'1 offener Konflikt':count+' offene Konflikte'):
      count?'Trainingseinträge prüfen ('+count+')':'Geprüfte Trainingseinträge');
    if (count) node(root,'p',live?'Beide Angaben bleiben im Verlauf erhalten.':'Beide Angaben bleiben gespeichert. Bis zur Entscheidung zählt der Eintrag im Training.');
    const history=document.createElement('details');
    history.open=!!expanded;
    node(history,'summary','Bisherige Entscheidungen'+(live?' ('+(rows.length-count)+')':''));
    const lastAction=row=>row.resolved?.at || row.undoHistory?.at(-1)?.undoneAt || '';
    if (live) rows.sort((a,b)=>lastAction(b).localeCompare(lastAction(a)));
    for (const r of rows) {
      const area=node(r.resolved?history:root,'article');
      node(area,'strong',describe(r,data));
      const hit=merge.locate(data,r);
      const same=hit && merge.equal(hit.value,r.current);
      const short=live && (same || r.resolved) && [r.current,r.alternate].every(v=>display(v).length<=12);
      const values=short?node(area,'div'):area;
      if (short) values.className='tr-pair';
      function show(title,v) {
        node(values,'small',title);
        node(values,'div',display(v)).className='tr-value';
      }
      show(r.resolved || !same?'Beim Abgleich':'Im Training',r.current);
      show('Andere Angabe',r.alternate);
      const buttons=document.createElement('div');
      buttons.className='form-actions';
      if (r.resolved) {
        const label=({keep:'Stand beibehalten',other:'Andere Angabe übernommen',sum:'Getrennte Serien addiert'})[r.resolved.action] || 'Geprüft';
        node(area,'p',label+(live && r.resolved.at?' · '+new Date(r.resolved.at).toLocaleTimeString('de-DE'):''));
        if (live && merge.canUndo(data,r)) {
          area.append(buttons);
          choose('undo','Rückgängig');
          if (options.recent?.id===r.id && options.recent.at===r.resolved.at) {
            const quick=document.createElement('div');
            quick.className='tr-undo';
            root.prepend(quick);
            node(quick,'strong',describe(r,data));
            node(quick,'p',label+(r.resolved.action==='sum'?' · '+display(hit.value):''));
            choose('undo','Rückgängig',quick);
          }
        } else if (live) {
          node(area,'p',r.path.length===1 && r.path[0]==='liveSession' && r.resolved.action==='other' && !r.resolved.clock
            ? 'Für diesen älteren Live-Verlauf fehlt der gespeicherte Vergleichsstand. Keine Rücknahme möglich.'
            : 'Der Eintrag hat sich inzwischen geändert. Die Rücknahme ist gesperrt, damit neuere Daten erhalten bleiben.');
        }
        continue;
      }
      if (!same) {
        show('Inzwischen im Training',hit?.value);
        node(area,'p','Der Eintrag hat sich inzwischen geändert. Du kannst den neuen Stand hier bestätigen.');
      }
      area.append(buttons);
      function choose(action,text,parent=buttons) {
        const button=node(parent,'button',text);
        button.type='button';button.className='btn small';
        button.onclick=async()=>{
          const valid=()=>root.isConnected && writable() && (!live || options.valid());
          if (!button.isConnected || !valid() || saving.has(root)) return;
          const undo=action==='undo';
          const changesClock=r.path.length===1 && r.path[0]==='liveSession' && (undo?r.resolved.action:action)==='other';
          if (changesClock && !window.confirm((undo?'Vorherigen Live-Verlauf wiederherstellen?':'Anderen Live-Verlauf übernehmen?')+' Dadurch können sich Übung, Uhr und Abschluss des Trainings ändern.')) return;
          const message=live?options.message:BT.util.toast;
          saving.add(root);
          root.inert=true;
          try {
            if (live) {
              options.busy(true);
              if (!options.ready()) await BT.storage.flush();
              if (!valid()) return;
              if (!options.ready()) {message('Bitte zuerst die letzte Eingabe erneut speichern.');return;}
            }
            const fresh=BT.storage.load(),record=fresh.trainingReviews?.find(x=>x.id===r.id);
            if (!record || !merge.equal(r,record) ||
                !merge.equal(hit?.value,merge.locate(fresh,record)?.value) || !merge.resolve(fresh,record,action)) {
              message('Der Stand hat sich geändert. Bitte nochmals prüfen.');return;
            }
            await BT.storage.save(fresh,{trainingOnly:true});
            if (live && valid()) options.saved(changesClock,record);
          } catch {
            if (valid()) message('Speichern fehlgeschlagen. Bitte erneut versuchen.');
          } finally {
            root.inert=false;
            saving.delete(root);
            if (live) options.busy(false);
            else if (root.isConnected) render(root);
          }
        };
      }
      choose('keep',same?'Stand beibehalten':'Aktuellen Stand bestätigen');
      if (same && r.alternate!==undefined) choose('other','Andere Angabe übernehmen');
      const combined=same && merge.sum(r);
      if (combined) {
        const hint=node(area,'p','Nur addieren, wenn die Geräte verschiedene Würfe gezählt haben. Beide starteten bei '+display(r.initial || {made:0,attempted:0})+'.');
        buttons.before(hint);
        choose('sum','Getrennte Serien addieren ('+display(combined)+')');
      }
    }
    if (rows.length>count) root.append(history);
  }
  return {notice,render};
})();
