window.BT = window.BT || {};

// Three-way merge for team training. A missing value is a deletion only if
// it existed in the last acknowledged snapshot. PostgreSQL reorders JSON keys.
BT.trainingMerge = (() => {
  const object = x => x !== null && typeof x === 'object' && !Array.isArray(x);
  const own = (x,k) => Object.prototype.hasOwnProperty.call(x || {},k);
  function equal(a,b) {
    if (a === b) return true;
    if (!a || !b || typeof a !== 'object' || typeof b !== 'object' ||
        Array.isArray(a)!==Array.isArray(b)) return false;
    const keys=Object.keys(a);
    return keys.length===Object.keys(b).length && keys.every(k=>own(b,k) && equal(a[k],b[k]));
  }
  const clone = x => x === undefined ? undefined : JSON.parse(JSON.stringify(x));
  const keys = {attendance:'playerId',entries:'playerId',freethrows:'playerId',
    fitness:'playerId',sprints:'playerId',shots:'category',drills:'id',blocks:'id',
    stations:'id',sketchIds:'value'};
  function identity(item,by) {
    const value = by==='value' ? item : item?.[by];
    return by==='category' && typeof value==='string' ? value.trim().toLowerCase() : value;
  }
  function indexed(list,by) {
    const map = new Map();
    for (const item of list) {
      const key=identity(item,by);
      if (typeof key!=='string' || !key || map.has(key)) return null;
      map.set(key,item);
    }
    return map;
  }
  function rebuild(t) {
    const session=t?.liveSession;
    if (!session?.blocks) return;
    session.presentCount=(BT.staff?.playerAttendance?.(t) || t.attendance || []).filter(a=>a.status==='present').length;
    if (session.status==='completed' && BT.trainingLive?.report) {
      session.report=BT.trainingLive.report(session);
    }
  }

  function one(base,local,remote,data) {
    const training=remote || local || base;
    const conflicts=[];
    function keep(path,a,b,initial) {
      // Preserve actual data when the other edit was a deletion.
      const current = b===undefined ? a : b;
      const alternate = b===undefined ? b : a;
      conflicts.push({path,current:clone(current),alternate:clone(alternate),initial:clone(initial)});
      return current;
    }
    function combine(old,a,b,path) {
      if (equal(a,b) || equal(a,old)) return b;
      if (equal(b,old)) return a;
      const field=path.at(-1), parent=path.at(-2);
      if (a===undefined || b===undefined) return keep(path,a,b,old);
      if (field==='updatedAt' || field==='editedAt') return String(a)>String(b) ? a : b;
      if (field==='liveSession' && object(a) && object(b)) return live(old,a,b,path);
      if (Array.isArray(a) && Array.isArray(b) && (old==null || Array.isArray(old))) {
        const before=old || [];
        if (field==='shotMap' || field==='times' || field==='events') {
          // Append-only observations retain their multiplicity. A reset or
          // edit of history must be reviewed instead of being silently undone.
          if (equal(a.slice(0,before.length),before) && equal(b.slice(0,before.length),before)) {
            const recorded=new Set(b.map(x=>x?.observationId).filter(Boolean));
            return [...b,...a.slice(before.length).filter(x=>!recorded.has(x?.observationId))];
          }
        }
        const by=Object.hasOwn(keys,field) && keys[field];
        if (by) {
          const [original,left,right]=[before,a,b].map(list=>indexed(list,by));
          if (original && left && right) {
            const order=equal([...right.keys()],[...original.keys()]) ?
              new Set([...left.keys(),...right.keys()]) : new Set([...right.keys(),...left.keys()]);
            const merged=[];
            for (const key of order) {
              const value=combine(original.get(key),left.get(key),right.get(key),[...path,{by,key}]);
              if (value!==undefined) merged.push(value);
            }
            if (field==='sketchIds' && merged.length>6) return keep(path,a,b,old);
            return merged;
          }
        }
        return keep(path,a,b,old);
      }
      if (object(a) && object(b) && (old==null || object(old))) {
        if (parent==='sprints' && (a.timeIds || b.timeIds)) {
          // A repeated time is a distinct sprint. The same observation
          // arriving twice after a lost response must still count only once.
          const pairs=x=>(x?.times || []).map((time,i)=>[x.timeIds?.[i] || 'legacy_'+i+'_'+time,time]);
          const before=pairs(old),left=pairs(a),right=pairs(b);
          if (!equal(left.slice(0,before.length),before) || !equal(right.slice(0,before.length),before))
            return keep(path,a,b,old);
          const combined=new Map([...right,...left]);
          return {...b,times:[...combined.values()],timeIds:[...combined.keys()]};
        }
        // Never mix makes from one counter with attempts from another.
        if (parent==='freethrows' || parent==='entries') {
          const empty=x=>!x.made && !x.attempted && !x.scoreRevision;
          if (!old && empty(a)) return b;
          if (!old && empty(b)) return a;
          return keep(path,a,b,old);
        }
        const out={};
        for (const k of new Set([...Object.keys(a),...Object.keys(b)])) {
          if (['__proto__','constructor','prototype'].includes(k)) continue;
          const val=combine(old?.[k],a[k],b[k],[...path,k]);
          if (val!==undefined) out[k]=val;
        }
        return out;
      }
      if (old===undefined && (a==null || a==='')) return b;
      if (old===undefined && (b==null || b==='')) return a;
      return keep(path,a,b,old);
    }

    // One coherent clock, including active index, intervals and completion.
    // Ratings and notes can be entered independently of the clock.
    function live(old,a,b,path) {
      const timeline=s=>s && [s.status,s.startedAt,s.completedAt,s.activeIndex,s.totalElapsedMs,s.totalRunningSince,
        s.blocks.map(x=>[x.id,x.status,x.elapsedMs,x.durationSeconds,x.runningSince,x.startedAt,x.endedAt])];
      if (![a,b,...(old?[old]:[])].every(s=>Array.isArray(s.blocks) && indexed(s.blocks,'id')))
        return keep(path,a,b,old);
      const ta=timeline(a),tb=timeline(b),to=timeline(old);
      const both=!equal(ta,tb) && !equal(ta,to) && !equal(tb,to);
      const primary=equal(tb,to) || (both && a.status==='completed' && b.status!=='completed') ? a : b;
      const other=primary===a ? b : a;
      const result=clone(primary);
      const byId=s=>indexed(s?.blocks || [],'id');
      const [prior,left,right]=[old,a,b].map(byId);
      for (const block of result.blocks) {
        const id=block.id;
        if (!left.has(id) || !right.has(id)) continue;
        for (const k of ['note','rating']) {
          block[k]=combine(prior.get(id)?.[k] ?? (k==='note'?'':null),left.get(id)[k],right.get(id)[k],
            [...path,'blocks',{by:'id',key:id},k]);
        }
      }
      const events=new Map();
      for (const e of [...(a.events || []),...(b.events || [])]) {
        events.set(JSON.stringify(e,Object.keys(e).sort()),e);
      }
      result.events=[...events.values()].sort((x,y)=>String(x.at).localeCompare(String(y.at)));
      if (both || other.blocks.some(x=>!result.blocks.some(y=>y.id===x.id))) keep(path,other,result);
      return result;
    }
    const result=clone(combine(base,local,remote,[]));
    if (result && !equal(local,remote) && !equal(local,base) && !equal(remote,base)) {
      if (result.liveSession?.status==='completed') {
        result.status='completed';
        result.endedAt=result.liveSession.completedAt || result.endedAt;
      }
      rebuild(result);
    }
    for (const c of conflicts) {
      const list=data.trainingReviews ||= [];
      if (c.path[0]==='liveSession' && c.path.length===1 && result?.liveSession) c.current=clone(result.liveSession);
      if (list.some(x=>!x.resolved && x.trainingId===training.id && equal(x.path,c.path) &&
        equal(x.alternate,c.alternate) && equal(x.current,c.current))) continue;
      list.push({id:BT.util.uuid('review_'),trainingId:training.id,date:training.date,
        createdAt:new Date().toISOString(),...c});
    }
    return result;
  }

  const part=data=>({trainings:data?.trainings || [],trainingReviews:data?.trainingReviews || []});
  function merge(base,local,remote,target) {
    const [before,a,b]=[base,local,remote].map(x=>indexed(x?.trainings || [],'id'));
    if (!before || !a || !b) throw Error('Training ohne eindeutige ID. Abgleich gestoppt, beide Datenstände bleiben erhalten.');
    // Reopening advances the review by one round. A stale copy of the
    // previous decision must not close it again, even with clock skew.
    const reviews=new Map((remote.trainingReviews || []).map(r=>[r.id,r]));
    const round=row=>row?.undoHistory?.length || 0;
    for (const row of local.trainingReviews || []) {
      const server=reviews.get(row.id);
      if (!server || round(row)>round(server) ||
          (round(row)===round(server) && row.resolved && !server.resolved)) reviews.set(row.id,row);
    }
    const result={...target,trainingReviews:[...reviews.values()],trainings:[]};
    for (const id of new Set([...b.keys(),...a.keys()])) {
      const item=one(before.get(id),a.get(id),b.get(id),result);
      if (item) result.trainings.push(item);
    }
    return result;
  }
  // Resolve by stable keys, never by stale indices or paths on a prototype.
  function locate(data,row) {
    let container=data.trainings,key=container.findIndex(t=>t.id===row.trainingId);
    if (key<0 || !Array.isArray(row.path)) return null;
    const training=container[key];
    for (const step of row.path) {
      container=container[key];
      if (typeof step==='string') {
        if (!object(container) || !own(container,step) || ['__proto__','constructor','prototype'].includes(step)) return null;
        key=step;
      } else {
        if (!Array.isArray(container) || !step || !Object.values(keys).includes(step.by)) return null;
        key=container.findIndex(x=>identity(x,step.by)===step.key);
        if (key<0) return null;
      }
    }
    return {training,container,key,value:container[key]};
  }
  function sum(row) {
    const a=row.current,b=row.alternate,base=row.initial || {made:0,attempted:0};
    if (!['entries','freethrows'].includes(row.path.at(-2)) || !a || !b || a.playerId!==b.playerId) return;
    if (![a,b,base].every(x=>Number.isSafeInteger(x.made) && Number.isSafeInteger(x.attempted) &&
      x.made>=0 && x.attempted>=x.made)) return;
    if (![a,b].every(x=>x.attempted>base.attempted && x.made>=base.made &&
      x.attempted-base.attempted>=x.made-base.made)) return;
    return {...a,made:a.made+b.made-base.made,attempted:a.attempted+b.attempted-base.attempted};
  }
  const completion=t=>clone({status:t.status,endedAt:t.endedAt});
  function chosenValue(row,action) {
    if (action==='keep') return row.current;
    if (action==='other') return row.alternate;
    if (action==='sum') {
      const result=sum(row);
      if (result) return {...result,scoreRevision:'sum_'+row.id};
    }
  }
  function canUndo(data,row) {
    const choice=row.resolved;
    if (!choice) return false;
    const hit=locate(data,row);
    if (!hit) return false;
    if (choice.action==='other' && hit.key==='liveSession') {
      return !!choice.clock && equal(hit.value,choice.clock.after) &&
        equal(completion(hit.training),choice.clock.completion);
    }
    const expected=chosenValue(row,choice.action);
    return expected!==undefined && equal(hit.value,expected);
  }
  function undo(data,row) {
    if (!canUndo(data,row)) return false;
    const {action,at,clock}=row.resolved;
    if (action!=='keep') {
      const {training,container,key}=locate(data,row);
      container[key]=clone(row.current);
      if (key==='liveSession') {
        for (const field of ['status','endedAt']) {
          if (own(clock.before,field)) training[field]=clock.before[field];
          else delete training[field];
        }
      }
      rebuild(training);
    }
    (row.undoHistory ||= []).push({action,at,undoneAt:new Date().toISOString()});
    delete row.resolved;
    return true;
  }
  function resolve(data,row,action) {
    if (action==='undo') return undo(data,row);
    const hit=locate(data,row);
    if (row.resolved || !['keep','other','sum'].includes(action)) return false;
    const decision={action,at:new Date().toISOString()};
    if (action!=='keep') {
      if (!hit || !equal(hit.value,row.current)) return false;
      const {training,container,key}=hit;
      const value=clone(chosenValue(row,action));
      if (value===undefined) return false;
      if (key==='liveSession') {
        decision.clock={before:completion(training)};
        for (const block of value.blocks || []) {
          const current=training.liveSession.blocks.find(x=>x.id===block.id);
          if (current) {block.note=current.note;block.rating=current.rating;}
        }
        value.events=training.liveSession.events;
        if (value.status==='completed') {
          training.status='completed';training.endedAt=value.completedAt;
        } else if (training.status==='completed') {
          delete training.endedAt;delete training.status;
        }
      }
      container[key]=value;
      rebuild(training);
      // The applied clock includes retained notes, ratings and rebuilt reports.
      // Comparing against the raw alternate could undo later live edits.
      if (decision.clock) {
        decision.clock.after=clone(value);
        decision.clock.completion=completion(training);
      }
    }
    row.resolved=decision;
    return true;
  }
  return {equal,one,merge,part,rebuild,identity,locate,sum,canUndo,resolve};
})();
