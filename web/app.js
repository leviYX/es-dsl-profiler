/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

'use strict';
const $ = id => document.getElementById(id);
const json = value => JSON.stringify(value, null, 2);
const fmt = n => n == null ? '未知' : n < 1000 ? n + ' ns' : n < 1e6 ? +(n / 1000).toFixed(2) + ' µs' : +(n / 1e6).toFixed(3) + ' ms';
function el(parent, tag, text = '', cls = '') {
    const child = document.createElement(tag);
    child.className = cls;
    child.textContent = text;
    parent.append(child);
    return child;
}
function bar(parent, value, max) {
    const fill = el(el(parent,'div','','track'),'div','','' + (value === max ? 'peak' : ''));
    fill.style.width = (max ? value / max * 100 : 0) + '%';
}
const example = {profile:true, query:{bool:{must:[{match:{message:'timeout'}}],
    filter:[{range:{timestamp:{gte:'now-30d'}}},{term:{service:'gateway'}}]}}};
function demoShard(id, factor) {
    function node(type, description, times, children = []) {
        const breakdown = {};
        let time = 0;
        for (const [key, [ms, count]] of Object.entries(times)) {
            breakdown[key] = ms * factor * 1e6;
            breakdown[key + '_count'] = count;
            time += breakdown[key];
        }
        return {type, description, time_in_nanos:time, breakdown, children};
    }
    return {index:'logs', shard_id:id, searches:[{query:[
        node('BooleanQuery','+message:timeout #timestamp:[…] #service:gateway',
            {build_scorer:[76,24], next_doc:[32,8500],score:[4,310]},[
                node('TermQuery','message:timeout',{next_doc:[12,8500],score:[3,310]}),
                node('PointRangeQuery','timestamp:[1730419200000 TO 1733011200000]',{build_scorer:[68,24],advance:[6,5100]}),
                node('TermQuery','service:gateway',{advance:[4,3000]})
            ])
    ],rewrite_time:factor*350000,collector:[{name:'TopScoreDocCollector',reason:'search_top_hits',time_in_nanos:factor*5200000}]}]};
}
const demo = {took:132,profile:{shards:[demoShard(0,1),demoShard(1,0.25)]}};
let data, tree = false, current, rows;
function shardName(i) {
    const s = data.shards[i];
    return s.index != null && s.shard_id != null ? s.index + ' [' + s.shard_id + ']' : s.id ?? '分片 ' + (i + 1);
}
function load(body, response, source) {
    const next = analyze(body,response);
    data = next;
    data.response = {profile:response.profile ?? {shards:response.shards},took:response.took,
        timed_out:response.timed_out,_shards:response._shards};
    $('fileError').textContent = '';
    $('source').textContent = source + (response.timed_out || response._shards?.failed ? ' · 部分结果（超时或分片失败）' : '');
    $('filter').replaceChildren(new Option('全部分片 (' + data.shards.length + ')',''));
    data.shards.forEach((s,i) => $('filter').add(new Option(shardName(i),i)));
    $('took').textContent = data.took == null ? '未提供' : data.took + ' ms';
    tree = false;
    filterRows();
}
function filterRows() {
    rows = data.rows.filter(r => !$('filter').value || r.shard === Number($('filter').value));
    current = rows.reduce((best,r) => !best || (r.self ?? -1) > (best.self ?? -1) ? r : best,null);
    $('count').textContent = rows.length;
    $('hot').textContent = fmt(current?.self);
    overview();
    render();
}
function render() {
    $('rank').className = tree ? '' : 'active';
    $('tree').className = tree ? 'active' : '';
    const list = $('list');
    list.replaceChildren();
    list.scrollTop = 0;
    const metric = r => tree ? r.total : r.self;
    const max = rows.reduce((a,r) => Math.max(a,metric(r)),0);
    const sorted = tree ? rows : [...rows].sort((a,b) => (b.self ?? -1) - (a.self ?? -1));
    for (const r of sorted) {
        const button = el(list,'button','','row');
        button.style.paddingLeft = 18 + (tree ? Math.min(8,r.depth)*17 : 0) + 'px';
        button.setAttribute('aria-pressed', r === current);
        const line = el(button,'div','','line');
        el(line,'b',(tree && r.depth ? '↳ ' : '') + label(r),'ellipsis');
        el(line,'b',fmt(metric(r)));
        el(button,'small',[shardName(r.shard),r.group,r.title,r.description].filter(Boolean).join(' · '));
        bar(button,metric(r),max);
        button.onclick = () => {
            list.querySelector('[aria-pressed=true]')?.setAttribute('aria-pressed',false);
            button.setAttribute('aria-pressed',true);
            current = r;
            detail(r);
        };
    }
    detail(current);
}
function detail(r) {
    const box = $('detail');
    box.replaceChildren();
    if (!r) return void el(box,'p','此分片没有计时节点。');
    el(box,'small',shardName(r.shard) + ' / ' + r.group);
    el(box,'h2',label(r));
    el(box,'small',r.title);
    el(box,'div',explain(r),'note');
    if (r.description) { const more = el(box,'details'); el(more,'summary','查看底层执行描述'); el(more,'code',r.description); }
    el(box,'p','含子节点 ' + fmt(r.total) + '　·　估算自身 ' + fmt(r.self));
    const top = r.parts[0];
    const hint = top && top[1] > 0 && stages.get(top[0]);
    if (hint) el(box,'p','最耗时的阶段是“' + hint[0] + '”。');
    el(box,'h3','阶段耗时（含子节点）');
    if (!top) el(box,'small',r.group.startsWith('查询改写') ? '将查询转换为可执行形式。检查通配符、正则和多词展开。' : 'Profile 未提供阶段明细。');
    for (const [name,time] of r.parts) {
        const part = el(box,'div','','part');
        const line = el(part,'div','','line');
        el(line,'b',stages.get(name)?.[0] ?? name);
        el(line,'b',(r.total ? (100*time/r.total).toFixed(1) + '% · ' : '') + fmt(time));
        const count = r.breakdown[name + '_count'];
        el(part,'small',name + (Number.isFinite(count) ? ' · ' + count.toLocaleString() + ' 次' + (count ? ' · 平均 ' + fmt(Math.round(time/count)) : '') : ''));
        bar(part,time,top[1]);
        if (time && stages.has(name)) el(part,'small',(meaning[name] ?? '') + stages.get(name)[1]);
    }
    el(box,'h3','可能对应的 DSL');
    el(box,'small',r.reason);
    for (const match of r.matches) {
        el(box,'div','$' + match.path);
        const snippet = match.type === 'function_score' ? {...match.item.function_score,query:'子查询见执行树'} : match.item;
        el(box,'pre',json(snippet));
    }
}
const meaning = {
    build_scorer:'ES 在每个索引分段准备匹配文档的迭代器，有时需要先生成整批候选文档。',
    next_doc:'逐个读取符合条件的文档编号。',
    advance:'跳过不可能命中的文档，让多个条件指向同一个候选文档。',
    match:'先粗略找到候选，再检查它们是否真的满足条件。',
    score:'为匹配文档计算与搜索内容的相关程度。',
    create_weight:'根据索引统计信息准备查询执行所需的数据。',
    collect:'将匹配的文档分配到统计桶或更新统计值。'
};
function uniqueClause(r) {
    return r.matches.length === 1 ? r.matches[0] : null;
}
function label(r) {
    const c = uniqueClause(r);
    if (c?.name) return '聚合统计 · ' + c.name;
    if (c?.type) {
        const name = actions.get(c.type) ?? c.type;
        return c.field ? c.field + ' · ' + name : name;
    }
    if (r.matches.length > 1) return (r.field ?? r.title) + ' · ' + r.matches.length + ' 个候选';
    if (r.field) return r.field + ' · ' + r.title;
    if (r.group.startsWith('收集器')) return r.description === 'search_top_hits' ? '选出排名靠前的结果' : '收集搜索结果';
    return ({BooleanQuery:'组合多个查询条件',TermQuery:'查找匹配词项',MatchAllDocsQuery:'匹配全部文档',ConstantScoreQuery:'按条件筛选并使用固定分数',IndexOrDocValuesQuery:'按索引或字段值筛选',fetch:'读取命中文档',FetchSourcePhase:'提取文档原文'})[r.title] ?? r.title;
}
function explain(r) {
    if (r.group === '聚合') return '对符合条件的文档分组或计算统计值。';
    if (r.group.startsWith('收集器')) return '处理匹配到的文档，筛选要返回或传给聚合的结果。计时可能与其他操作重叠。';
    if (r.group === '取回文档') return '按命中的文档编号读取需要返回的字段和内容。';
    if (r.group.startsWith('查询改写')) return '把搜索条件转换为索引可以直接执行的查询。';
    if (r.title === 'FunctionScoreQuery') return '在原有相关性分数上应用评分函数。函数权重改变结果分数，不能用它推算执行耗时。';
    if (r.title === 'DisjunctionMaxQuery') return '从多个匹配条件中选最高分，并按配置计入其他条件的部分分数。';
    if (r.title === 'BooleanQuery') return '把多个条件的结果合并，判断哪些文档满足完整查询。下方阶段时间也包括内部各项条件。';
    const c = uniqueClause(r);
    if (c?.field) {
        const key = Object.keys(c.item)[0];
        if (key === 'geo_distance') return '按距离过滤文档。先通过空间索引缩小候选范围，再检查是否落在指定半径内。';
        if (key === 'prefix') return '在词典中寻找以指定文本开头的词项，再匹配相关文档。短前缀可能命中大量词项。';
        if (key === 'multi_match') return '同一段文本在多个字段上检索。分词后，每个词可能成为单独的执行节点。';
        if (key === 'match_phrase') return '检查词项出现的位置和顺序，允许的间隔由 slop 控制。';
        if (key === 'term') return '在索引中查找指定值并读取匹配文档。权重影响分数，不代表耗时倍数。';
        if (key === 'range') return '找出 ' + c.field + ' 在指定区间内的文档。';
        if (key.startsWith('match')) return '查找搜索文本经分词后得到的词项。一个文本条件可能生成多个查询节点。';
        return '根据 ' + c.field + ' 字段上的条件筛选文档。';
    }
    return '此处记录一个执行步骤。查询改写后，步骤与原始条件可能无法一一对应。';
}
function overview() {
    const box = $('overview');
    box.replaceChildren();
    const entries = queryGroups(rows);
    if (!entries.length) return;
    const total = entries.reduce((sum,g) => sum+g.time,0);
    const pct = g => g.time/total < .0005 ? '<0.1%' : (g.time*100/total).toFixed(1)+'%';
    const title = g => label(g.peak) + (uniqueClause(g.peak) ? '' : ' · ' + g.kind);
    el(box,'h2','查询开销分布');
    el(box,'div','“' + title(entries[0]) + '”占比最高，约为 ' + pct(entries[0]) + '。展开查看各分片的执行节点。');
    const stack = el(box,'div','','stack');
    const table = el(box,'div','','groups');
    const header = el(table,'div','','groupLine muted');
    for (const text of ['查询条件或操作','占比','累计自身耗时','节点数']) el(header,'span',text);
    function select(r) {
        current = r;
        render();
        $('list').querySelector('[aria-pressed=true]').scrollIntoView({block:'nearest'});
        $('detail').scrollIntoView({block:'nearest'});
    }
    entries.forEach((g,i) => {
        const color = ['#ca6128','#087f76','#3768b4','#7956b2','#9a6a13','#56687d'][i%6];
        const part = el(stack,'div');
        part.style.background = color;
        part.style.flex = g.time + ' 1 0';
        part.title = title(g) + ' ' + pct(g);
        const details = el(table,'details');
        const summary = el(details,'summary','','groupLine');
        const name = el(summary,'b',title(g));
        name.style.borderLeft = '4px solid ' + color;
        el(summary,'b',pct(g));
        el(summary,'span',fmt(g.time));
        el(summary,'span',g.nodes.length + '  ▾');
        const content = el(details,'div','','groupContent');
        el(content,'div',g.peak.reason,'muted');
        if (g.peak.matches.length) {
            for (const match of g.peak.matches) el(content,'code','$' + match.path);
        } else if (g.peak.description) el(content,'code',g.peak.description);
        const ordered = [...g.nodes].sort((a,b)=>b.self-a.self);
        for (const r of ordered) {
            const top = r.parts[0];
            const phase = top?.[1] ? ' · 含子节点最慢阶段为' + (stages.get(top[0])?.[0] ?? top[0]) : '';
            const btn = el(content,'button',shardName(r.shard) + ' · ' + r.title + ' · 自身 ' + fmt(r.self) + phase + '　查看详情 →');
            btn.onclick = () => select(r);
        }
    });
    const unresolved = entries.filter(g=>!uniqueClause(g.peak) && !g.peak.hasChildren);
    const omitted = rows.filter(r=>r.group.startsWith('查询 · ') && r.self==null).length;
    const note = unresolved.length ? '有 ' + unresolved.length + ' 组叶节点无法唯一归属，已按执行类型和描述单列。' : '';
    el(box,'div',note + '按当前分片累计查询自身耗时，排除 ' + omitted + ' 个无法估算的节点。占比不代表请求用时。聚合、收集和读取单独列在下方。','muted');
    const phases = phaseTotals(rows);
    if (phases.length) {
        const view = el(box,'details','', 'note');
        const top = phases[0];
        const sum = phases.reduce((n,p)=>n+p.time,0);
        el(view,'summary','执行阶段分布 · ' + (stages.get(top.key)?.[0] ?? top.key) + '最高，占 ' + (100*top.time/sum).toFixed(1) + '%');
        el(view,'p','只统计查询根节点的阶段时间，避免重复累计子节点。父级操作可能包含不同类型的子操作。');
        for (const p of phases) {
            const part = el(view,'div','','part');
            const line = el(part,'div','','line');
            el(line,'b',stages.get(p.key)?.[0] ?? p.key);
            el(line,'b',(100*p.time/sum).toFixed(1)+'% · '+fmt(p.time));
            bar(part,p.time,top.time);
            el(part,'small',p.key + (p.count != null ? ' · ' + p.count.toLocaleString() + ' 次　' : '　') + (meaning[p.key] ?? stages.get(p.key)?.[1] ?? ''));
        }
    }
    const sort = [].concat(data.body?.sort ?? []);
    const geoSort = sort.some(s=>s?._geo_distance);
    const functions = data.body.query?.function_score?.functions ?? [];
    if (geoSort || functions.length || data.body._source?.includes) {
        const info = el(box,'details','','note');
        el(info,'summary','哪些开销无法单独计时？');
        if (functions.length) el(info,'p','函数评分包含 ' + functions.map(f=>Object.keys(f).filter(k=>!["filter","weight"].includes(k)).join('、') || '权重').join('、') + '。父节点的 score 也包含子查询评分，不能当作每个函数的独立耗时。');
        if (geoSort) el(info,'p','距离排序在收集候选结果时比较距离，和距离过滤是两个操作。Profile 通常不单列每个排序字段的比较时间。');
        if (data.body._source?.includes) el(info,'p','_source 字段筛选可查看取回文档阶段的加载与处理时间。Profile 通常没有每个返回字段的独立耗时。');
    }
}
$('save').onclick = () => {
    const link = document.createElement('a');
    const content = JSON.stringify({dsl:data.body,response:data.response});
    link.href = URL.createObjectURL(new Blob([content],{type:'application/json'}));
    link.download = 'es-dsl-profiler-' + Date.now() + '.json';
    link.click();
    setTimeout(()=>URL.revokeObjectURL(link.href),30000);
};
$('save').title = '保存 DSL 和 Profile，可能包含敏感查询值，请妥善保管';
$('import').onclick = () => $('file').click();
$('file').onchange = async () => {
    const file = $('file').files[0];
    if (!file) return;
    try {
        const obj = JSON.parse(await file.text());
        const body = obj.dsl ?? {};
        if (!body || typeof body !== 'object' || Array.isArray(body)) throw Error('文件中的 DSL 必须是 JSON 对象');
        load(body,obj.response ?? obj,'离线 · ' + file.name + (obj.dsl ? '' : '（无 DSL）'));
    } catch(e) {
        $('fileError').textContent = '无法打开分析文件。' + e.message;
    } finally {
        $('file').value = '';
    }
};
$('filter').onchange = filterRows;
$('rank').onclick = () => {tree = false; render();};
$('tree').onclick = () => {tree = true; render();};
$('open').onclick = () => $('editor').showModal();
$('close').onclick = () => $('editor').close();
$('clear').onclick = () => { $('dsl').value = $('error').textContent = ''; };
function updateProtocol() {
    const tls = /^https:\/\//i.test($('address').value.trim());
    $('protocol').textContent = tls ? 'HTTPS 加密连接，使用系统或已配置的 CA 验证证书。' :
        'HTTP 直连，无需证书。可直接输入 IP:端口。' +
        ($('auth').value === 'none' ? '' : '凭据将明文传输，请仅在可信网络使用。');
    $('protocol').style.color = !tls && $('auth').value !== 'none' ? '#ab3714' : '';
}
$('address').oninput = updateProtocol;
updateProtocol();
$('auth').onchange = () => {
    updateProtocol();
    $('userLabel').hidden = $('auth').value !== 'basic';
    $('secretLabel').hidden = $('auth').value === 'none';
    $('secretTitle').textContent = $('auth').value === 'key' ? 'API Key（encoded）' : '密码';
    $('secret').value = '';
};
let controller;
$('editor').onclose = () => controller?.abort();
$('fields').oninput = () => { $('status').textContent = ''; };
async function execute(test) {
    const params = {};
    for (const key of ['address','auth','username','secret','index','dsl']) params[key] = $(key).value;
    params.index = params.index.trim();
    $('error').textContent = '';
    $('status').textContent = test ? '正在连接…' : '正在执行查询…';
    $('fields').disabled = $('run').disabled = $('clear').disabled = true;
    controller = new AbortController();
    try {
        const res = await fetch(test ? '/api/test' : '/api/profile',{
            method:'POST',headers:{'Content-Type':'application/json'},signal:controller.signal,
            body:JSON.stringify(params)
        });
        if (!res.ok) throw Error(await res.text());
        const response = await res.json();
        if (test) {
            $('status').textContent = '已连接 · ' + response.cluster_name + ' · ES ' + response.version.number;
        } else {
            load(JSON.parse(params.dsl),response,params.address + ' / ' + params.index);
            $('status').textContent = '';
            $('editor').close();
        }
    } catch (e) {
        $('status').textContent = '';
        if (e.name !== 'AbortError') $('error').textContent = e.message;
    } finally {
        controller = null;
        $('fields').disabled = $('run').disabled = $('clear').disabled = false;
    }
}
$('test').onclick = () => execute(true);
$('run').onclick = () => execute(false);
$('dsl').value = json({query:{match_all:{}},size:10});
load(example,demo,'模拟示例');
