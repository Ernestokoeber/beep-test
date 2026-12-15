window.BT = window.BT || {};

BT.trainingReview = (() => {
  const merge=BT.trainingMerge;
  const labels={attendance:'Anwesenheit',entries:'Würfe',freethrows:'Freiwürfe',fitness:'Fitness',
    shots:'Feldwürfe',status:'Status',late:'Verspätet',sprints:'Sprints',times:'Zeiten',note:'Notiz',
    plan:'Plan',drills:'Übungen',blocks:'Übungen',shotMap:'Wurfkarte',rating:'Bewertung',
    liveSession:'Live-Verlauf',startTime:'Beginn',date:'Datum',endedAt:'Abschluss',minutes:'Minuten',
    present:'Anwesend',absent:'Abwesend',excused:'Entschuldigt',worked:'Gelungen',repeat:'Wiederholen',
    problem:'Problem',completed:'Abgeschlossen',active:'Läuft',true:'Ja',false:'Nein'};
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
    if (Array.isArray(value.blocks)) return [label(value.status),...value.blocks.map(b=>
      b.name+' · '+Math.round(b.elapsedMs/1000)+' s · '+label(b.status)+(b.note?' · '+b.note:''))].join('\n');
    return JSON.stringify(value,(k,v)=>/token|secret|password|apiKey|scoreRevision/i.test(k)?undefined:v,2);
  }
  const snapshots=new WeakMap();
  function render(root) {
    if (!root) return;
    const data=writable()?BT.storage.load():null;
    const rows=data?.trainingReviews || [];
    if (!rows.length) {root.hidden=true;root.replaceChildren();snapshots.delete(root);return;}
    const snapshot=JSON.stringify(rows.map(r=>[r,merge.locate(data,r)?.value]));
    if (snapshots.get(root)===snapshot) return;
    snapshots.set(root,snapshot);
    root.replaceChildren();root.hidden=false;
    const count=rows.filter(r=>!r.resolved).length;
    node(root,'h3',count?'Trainingseinträge prüfen ('+count+')':'Geprüfte Trainingseinträge');
    if (count) node(root,'p','Beide Angaben bleiben gespeichert. Bis zur Entscheidung zählt der Eintrag im Training.');
    const history=document.createElement('details');
    node(history,'summary','Bisherige Entscheidungen');
    for (const r of rows) {
      const area=node(r.resolved?history:root,'article');
      node(area,'strong',describe(r,data));
      const hit=merge.locate(data,r);
      const same=hit && merge.equal(hit.value,r.current);
      function show(title,v) {
        node(area,'small',title);
        node(area,'div',display(v)).className='tr-value';
      }
      show(r.resolved || !same?'Beim Abgleich':'Im Training',r.current);
      show('Andere Angabe',r.alternate);
      if (r.resolved) {
        node(area,'p',({keep:'Stand beibehalten',other:'Andere Angabe übernommen',sum:'Getrennte Serien addiert'})[r.resolved.action] || 'Geprüft');
        continue;
      }
      if (!same) {
        show('Inzwischen im Training',hit?.value);
        node(area,'p','Der Eintrag hat sich geändert. Prüfe den aktuellen Stand direkt im Training.');
      }
      const buttons=node(area,'div');
      buttons.className='form-actions';
      function choose(action,text) {
        const button=node(buttons,'button',text);
        button.type='button';button.className='btn small';
        button.onclick=async()=>{
          if (!root.isConnected || !writable()) return;
          const fresh=BT.storage.load(),record=fresh.trainingReviews?.find(x=>x.id===r.id);
          if (!record || !merge.equal(r,record) ||
              !merge.equal(hit?.value,merge.locate(fresh,record)?.value) || !merge.resolve(fresh,record,action)) {
            BT.util.toast('Der Stand hat sich geändert. Bitte nochmals prüfen.');render(root);return;
          }
          try {
            await BT.storage.save(fresh,{trainingOnly:true});
            if (root.isConnected) render(root);
          } catch { BT.util.toast('Speichern fehlgeschlagen. Bitte erneut versuchen.');render(root); }
        };
      }
      choose('keep',same?'Stand beibehalten':'Als geprüft markieren');
      if (same && r.alternate!==undefined) choose('other','Andere Angabe übernehmen');
      const combined=same && merge.sum(r);
      if (combined) {
        node(area,'p','Nur addieren, wenn die Geräte verschiedene Würfe gezählt haben. Beide starteten bei '+display(r.initial || {made:0,attempted:0})+'.');
        choose('sum','Getrennte Serien addieren ('+display(combined)+')');
      }
    }
    if (rows.length>count) root.append(history);
  }
  function describeOpen(row,data) {
    const hit=merge.locate(data,row);
    return {title:describe(row,data),current:display(hit?.value),alternate:display(row.alternate)};
  }
  return {notice,render,describeOpen};
})();
