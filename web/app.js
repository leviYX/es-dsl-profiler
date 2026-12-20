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
    el(box,'small',(uniqueClause(r)?'推测 · ':'')+r.reason);
    for (const match of r.matches) {
        el(box,'div','$' + match.path);
        const snippet = match.type === 'function_score' ? {...match.item.function_score,query:'子查询见执行树'} : match.item;
        el(box,'pre',json(snippet));
    }
}
const meaning = {
    build_scorer:'系统要先在每个索引分段准备一份查找匹配文档的方法，有时还要先找出一批可能命中的文档。',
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
function advice(group) {
    const r=group.peak;
    const clause=uniqueClause(r);
    const type=clause?.type;
    if (!clause) return '先展开执行树，检查子操作和候选条件。当前证据无法确认单一条件，保留原查询做对照。';
    const stage=r.parts[0]?.[1] ? r.parts[0][0] : null;
    const ideas={
        prefix:'检查该字段的映射和前缀查询设置。在相同数据和分片条件下，比较更具体的前缀及增加选择性过滤后的 Profile。',
        wildcard:'检查通配符是否以固定文本开头，以及匹配词项规模。逐步收窄模式并对比 Profile。',
        regexp:'检查正则表达式是否能以前缀收窄词典扫描。逐步简化表达式并对比 Profile。',
        match_phrase:'核对字段分词器与短语位置设置。用相同文本分别比较普通全文匹配和短语匹配，确认召回差异。',
        multi_match:'检查参与搜索的字段数、字段映射和分析器。减少字段或限制搜索范围后分别对比。',
        geo_distance:'核对 geo_point 映射、搜索半径和坐标。单独调整半径做对比，并把距离过滤与距离排序分开评估。',
        range:'在测试环境只缩小这个范围。若是时间条件，可以把最近 30 天改成最近 7 天。比较同一操作的耗时，并确认少查的数据能否接受。',
        term:'确认字段映射和值类型符合预期。若用于筛选，比较放入 filter 上下文后的结果和评分变化。',
        function_score:'分别检查函数过滤条件和评分表达式。一次只关闭或简化一个函数，对比结果排序与评分阶段耗时。',
        script_score:'检查脚本是否对大量候选文档逐个执行。先缩小候选集，再比较脚本开销与结果相关性。',
        dis_max:'检查分支数量及每个分支的匹配范围。逐个对比移除分支时的 Profile 和召回变化。',
        nested:'核对 nested mapping、路径和子文档数量。对比该条件单独执行时的候选规模与分段耗时。',
        has_child:'检查关联子文档数量和 join 条件。比较缩小子文档候选集后的执行耗时。',
        has_parent:'检查父子关系规模和 join 条件。比较缩小父文档候选集后的执行耗时。'
    };
    let next=ideas[type];
    if (!next && stage==='build_scorer') next='重点看每段构建匹配器耗时，并检查查询会访问多少分段、范围或条件命中规模。单独收窄一个条件后复测。';
    if (!next && stage==='next_doc') next='查看遍历调用次数和平均耗时。用更窄时间范围或选择性更高的过滤条件做单项对比。';
    if (!next && stage==='advance') next='查看跳转调用次数和平均耗时。逐个核对组合条件的候选量，并比较增加有效过滤条件后的变化。';
    if (!next && stage==='score') next='确认此条件是否必须参与打分。可在测试环境比较 filter 上下文或简化评分后的 Profile，同时检查排序和相关性。';
    if (!next && stage==='match') next='查看二次验证调用次数和平均耗时，检查短语、地理或脚本条件是否在很大的候选集合上运行。';
    if (!next) next='先检查下方执行阶段、调用次数和对应的分片，再一次只改变一个查询条件进行对照。';
    return next;
}
function nodeConfidence(group) {
    const c=uniqueClause(group.peak);
    return c ? '推测 · '+group.peak.reason : group.kind==='组合操作' ? '父级组合节点，含子操作' : group.kind==='多个候选' ? '多个 DSL 条件可能产生此节点' : 'Profile 没有明确对应的 DSL 条件';
}
function overview() {
    const box=$('overview');
    box.replaceChildren();
    const entries=queryGroups(rows);
    const rewrites=rewriteTotals(rows);
    const partial = data.response.timed_out || data.response._shards?.failed;
    if (partial) el(box,'p','结果不完整。部分分片失败或查询超时，以下数据只来自已返回的部分。请先确认失败原因，再判断哪些条件值得调整。','alert');
    if (!rows.length) {
        el(box,'p','这个分片没有返回计时明细，请切换到全部分片。');
        return;
    }
    const categories = new Map();
    for (const row of rows) {
        if (row.depth) continue;
        const name = row.group.startsWith('查询 · kNN') ? '向量匹配' : row.group.split(' · ')[0];
        const group = categories.get(name) ?? {name,time:0,peak:row};
        group.time += row.total;
        if (row.total > group.peak.total) group.peak = row;
        categories.set(name,group);
    }
    const operations = [...categories.values()].sort((a,b)=>b.time-a.time);
    const largest = operations[0];
    const descriptions = {
        '查询':'筛选文档并计算相关性',
        '收集器':'从匹配结果中选出需要返回或统计的文档',
        '取回文档':'读取命中文档的字段和原文',
        '聚合':'将匹配的文档分组并计算统计值',
        '查询改写':'把搜索条件转换成索引能够执行的查询',
        '向量搜索':'寻找与目标向量接近的文档',
        '向量匹配':'检查向量候选结果',
        'DFS':'汇总各分片的词项和字段统计'
    };
    const nextStep = {
        '聚合':'在测试环境只减少分组数量，核对统计结果和聚合耗时。',
        '收集器':'在测试环境只减少返回条数，观察收集耗时，并核对前几条结果的顺序。',
        '取回文档':'在测试环境只减少返回字段，检查读取耗时和业务必需字段。',
        '查询改写':'检查前缀、通配符和模糊匹配。一次只收窄一个模式，对比改写耗时和漏掉的结果。',
        '向量搜索':'在测试环境调整候选数量，对比向量搜索耗时和前几条结果的相关性。',
        'DFS':'对比参与搜索的字段数和分片数，检查查询是否覆盖了不需要的索引。'
    };
    const queryRows=rows.filter(r=>r.group.startsWith('查询 · '));
    const known=queryRows.filter(r=>r.self!=null);
    const knownTime=known.reduce((n,r)=>n+r.self,0);
    const attributable=entries.filter(g=>uniqueClause(g.peak)).reduce((n,g)=>n+g.time,0);
    const confidentlyMatched=entries.filter(g=>g.peak.confidence==='strong').reduce((n,g)=>n+g.time,0);
    const unresolved=entries.filter(g=>!uniqueClause(g.peak)).reduce((n,g)=>n+g.time,0);
    const omitted=queryRows.length-known.length;
    const pct=n=>knownTime ? (100*n/knownTime).toFixed(1)+'%' : '—';

    el(box,'small','本次观察  /  '+$('filter').selectedOptions[0].textContent);
    const leader = entries[0];
    const highlight = largest.name==='查询' && leader && !partial;
    if (partial) {
        el(box,'h2','先确认搜索是否完整，再比较耗时','reportTitle');
        el(box,'p','请检查超时设置和失败分片的错误信息。必要时缩小索引范围，在测试环境重新分析。','reportLead');
    } else if (!largest.time) {
        el(box,'h2','没有记录到正耗时，暂时无法判断优先级','reportTitle');
    } else if (highlight) {
        el(box,'h2','优先检查「'+label(leader.peak)+'」','reportTitle');
        el(box,'p','这项操作累计约 '+fmt(leader.time)+'，占已估算查询开销的 '+pct(leader.time)+'。'+(uniqueClause(leader.peak)?'对应的查询条件由工具推测。':'目前还不能把这段时间归到一个具体条件。'),'reportLead');
    } else {
        el(box,'h2','优先检查「'+largest.name+'」','reportTitle');
        el(box,'p',(descriptions[largest.name]??largest.name)+'。这类操作累计记录了 '+fmt(largest.time)+'，其中单次最高为 '+fmt(largest.peak.total)+'，出现在 '+shardName(largest.peak.shard)+'。','reportLead');
        el(box,'p',nextStep[largest.name]??'展开下方执行记录，查看具体阶段和调用次数。','note');
    }
    const summary = el(box,'details','','method');
    el(summary,'summary','各类操作花了多久 · '+operations.length+' 类');
    el(summary,'p','分片是分开存放数据的部分，可以同时工作。这里只累加每类操作最外层的记录。操作之间可能重叠，不能相加推算等待时间。');
    for (const op of operations) {
        const line=el(summary,'div','','line');
        el(line,'b',op.name+' · '+(descriptions[op.name]??'查看下方明细'));
        el(line,'b',fmt(op.time));
        bar(summary,op.time,largest.time);
    }
    if (queryRows.length) {
        const method=el(box,'details','','method');
        el(method,'summary','占比怎么算？哪些条件还不能确认？');
        el(method,'p','这里用每个操作的总时间减去直接子操作的时间，估算它自身的开销。占比分母为这些估算值之和（'+fmt(knownTime)+'），不含改写、聚合、收集和读取。分片筛选不会改变整次请求的耗时。');
        el(method,'p','共 '+queryRows.length+' 个查询节点，其中 '+omitted+' 个因计时重叠等原因无法估算。约 '+pct(attributable)+' 的已估算开销找到一个候选条件，其中有值或权重等额外线索的部分占全部已估算开销的 '+pct(confidentlyMatched)+'。这些比例无法衡量匹配准确率。');
        if (unresolved) el(method,'p','另有 '+fmt(unresolved)+' 无法归到唯一条件。查看下方的组合操作或多个候选，避免随意删除条件。');
    }
    if (entries.length) {
        el(box,'h3',partial?'已返回的查询记录':'查询中最值得检查的操作');
        for (const [index,g] of entries.slice(0,3).entries()) {
            const section=el(box,'details','','finding');
            section.open=index===0 && !!highlight;
            const headline=el(section,'summary','','line');
            el(headline,'b',(index+1)+'. '+label(g.peak)+' ▾');
            el(headline,'b',pct(g.time)+' · '+fmt(g.time));
            el(section,'p',explain(g.peak));
            el(section,'span',nodeConfidence(g),'tag'+(g.peak.confidence==='strong'?'':' warn'));
            const path=uniqueClause(g.peak)?.path;
            if (path) {
                const match=uniqueClause(g.peak);
                const show=el(section,'details');
                el(show,'summary','查看可能对应的查询条件');
                el(show,'code','$'+path);
                el(show,'pre',json(match.item));
            }
            const r=g.peak;
            const top=r.parts[0];
            if (top && top[1]>0) {
                const stage=stages.get(top[0])?.[0]??top[0];
                const count=r.breakdown[top[0]+'_count'];
                el(section,'p','单个节点中，'+shardName(r.shard)+' 的自身开销最高，约 '+fmt(r.self)+'。在这个节点内，「'+stage+'」用时 '+fmt(top[1])+(r.hasChildren?'（含下级操作）':'')+(count?'，共调用 '+count.toLocaleString()+' 次':'')+'。'+(meaning[top[0]]??''));
            } else el(section,'p','这项操作没有返回可用的阶段明细。');
            const shardTotals=new Map();
            for (const node of g.nodes) shardTotals.set(node.shard,(shardTotals.get(node.shard)??0)+node.self);
            const shard=[...shardTotals].sort((a,b)=>b[1]-a[1])[0];
            if (shard && shardTotals.size>1) el(section,'p','该项耗时最高的分片是 '+shardName(shard[0])+'，估算自身耗时 '+fmt(shard[1])+'。');
            if (!partial) el(section,'p','下一步 · '+advice(g),'note');
            const jump=el(section,'button','查看这条执行记录 →');
            jump.onclick=()=>{current=g.peak;render();$('detail').scrollIntoView({block:'start'});};
        }
    }

    if (entries.length) {
        el(box,'p','复测时固定索引和数据范围，每次只改一项。交替运行原查询和修改版多次，比较典型耗时，并核对命中内容和排序。最终用关闭分析的请求确认实际提速。','muted');
        el(box,'h3','全部查询操作 · 展开查看分片和执行证据');
        const total=entries.reduce((sum,g)=>sum+g.time,0);
        const groupPct=g=>total?(100*g.time/total).toFixed(1)+'%':'—';
        const title=g=>label(g.peak)+(uniqueClause(g.peak)?'':' · '+g.kind);
        const stack=el(box,'div','','stack');
        const table=el(box,'div','','groups');
        const header=el(table,'div','','groupLine muted');
        for (const text of ['查询条件或操作','查询耗时占比','累计自身耗时','节点数']) el(header,'span',text);
        function select(r) {
            current=r;render();
            $('list').querySelector('[aria-pressed=true]')?.scrollIntoView({block:'nearest'});
            $('detail').scrollIntoView({block:'nearest'});
        }
        entries.forEach((g,i)=>{
            const color=['#ca6128','#087f76','#3768b4','#7956b2','#9a6a13','#56687d'][i%6];
            const part=el(stack,'div');part.style.background=color;part.style.flex=g.time+' 1 0';part.title=title(g)+' '+groupPct(g);
            const details=el(table,'details');
            const summary=el(details,'summary','','groupLine');
            const name=el(summary,'b',title(g));name.style.borderLeft='4px solid '+color;
            el(summary,'b',groupPct(g));el(summary,'span',fmt(g.time));el(summary,'span',g.nodes.length+' ▾');
            const content=el(details,'div','','groupContent');
            el(content,'div',nodeConfidence(g),'muted');
            if (g.nodes.some(n=>n.matches.length>1)) for (const candidate of new Set(g.nodes.flatMap(n=>n.matches.map(c=>c.path)))) el(content,'code','$'+candidate);
            else if (uniqueClause(g.peak)) el(content,'code','$'+uniqueClause(g.peak).path);
            else if (g.peak.description) el(content,'code',g.peak.description);
            for (const r of [...g.nodes].sort((a,b)=>b.self-a.self)) {
                const phase=r.parts[0];
                const suffix=phase?.[1]?' · 含子节点最耗时阶段 '+(stages.get(phase[0])?.[0]??phase[0]):'';
                const button=el(content,'button',shardName(r.shard)+' · '+r.title+' · 自身 '+fmt(r.self)+suffix+' · 查看详情');
                button.onclick=()=>select(r);
            }
        });
    }

    if (rewrites.count) {
        const details=el(box,'details','','note');
        el(details,'summary','Lucene 查询改写 · '+fmt(rewrites.time)+' · '+rewrites.count+' 条分片记录');
        el(details,'p','搜索前，系统会把条件转换成索引能执行的形式。这里只记录改写总时间，无法判断每轮改写或每个条件花了多久。');
        for (const row of rewrites.entries) el(details,'div',shardName(row.shard)+' · '+fmt(row.total));
    }

    const phases=phaseTotals(rows);
    if (phases.length) {
        const details=el(box,'details','','note');
        const sum=phases.reduce((n,p)=>n+p.time,0);
        el(details,'summary','查询执行阶段 · '+(stages.get(phases[0].key)?.[0]??phases[0].key)+'占比最高');
        el(details,'p','只汇总查询根节点的阶段计时，避免把子节点重复累加。这里的百分比以这些阶段计时之和为分母，与上方 DSL 分布的分母不同。');
        for (const phase of phases) {
            const part=el(details,'div','','part');
            const line=el(part,'div','','line');
            el(line,'b',stages.get(phase.key)?.[0]??phase.key);
            el(line,'b',(100*phase.time/sum).toFixed(1)+'% · '+fmt(phase.time));
            bar(part,phase.time,phases[0].time);
            el(part,'small',phase.key+(phase.count!=null?' · '+phase.count.toLocaleString()+' 次':'')+' · '+(meaning[phase.key]??stages.get(phase.key)?.[1]??'Profile 提供的查询阶段计时。'));
        }
    }

    const body=data.body??{};
    const sort=Array.isArray(body.sort)?body.sort:[body.sort].filter(Boolean);
    const functions=Array.isArray(body.query?.function_score?.functions) ? body.query.function_score.functions : [];
    const omissions=[];
    if (functions.length) omissions.push('function_score 的 '+functions.map(f=>Object.keys(f).filter(k=>!['filter','weight'].includes(k)).join('、')||'权重').join('、')+' 不能单独计时。Profile 中的父级 score 会同时包含查询和评分函数工作。');
    if (sort.some(s=>s?._geo_distance)) omissions.push('Profile 不单列 _geo_distance 排序的每次距离计算；这和 geo_distance 查询过滤是不同工作。');
    if (body._source?.includes||body._source?.excludes) omissions.push('Profile 提供读取和处理文档的阶段计时，但没有每个 _source 字段的独立耗时。');
    omissions.push('ES Profile 不包含网络、请求排队、协调节点合并结果等完整请求开销；Profile 本身也会增加测量开销。');
    const limits=el(box,'details','','method');
    el(limits,'summary','本次分析的已知盲区和限制');
    for (const item of omissions) el(limits,'p',item);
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
