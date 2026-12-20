/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

'use strict';

const stages = new Map([
    ['create_weight', ['准备查询', '检查词典查找和查询展开规模。']],
    ['count_weight', ['统计命中数', '若业务允许，测试降低 track_total_hits。']],
    ['build_scorer', ['构建匹配器', '检查分段数量和范围、多值条件。即使不打分，过滤也需要构造匹配器。']],
    ['next_doc', ['逐条遍历', '检查候选文档数量，尝试缩小时间范围或增加选择性高的过滤条件。']],
    ['advance', ['跳转到候选文档', '检查多个条件的命中量差异，单独测试宽范围条件。']],
    ['match', ['二次验证', '检查短语、地理或脚本条件，尝试先缩小候选集。']],
    ['score', ['计算相关性', '检查打分脚本。无需相关性的条件可测试放入 bool.filter，注意排序变化。']],
    ['shallow_advance', ['定位评分块', '检查候选集规模和排序需求。']],
    ['compute_max_score', ['计算评分上限', '检查返回条数和打分复杂度。']],
    ['set_min_competitive_score', ['更新入选分数线', '检查返回条数和排序需求。']],
    ['collect', ['收集文档', '检查聚合参与文档量、字段基数和桶数量。']],
    ['build_aggregation', ['生成聚合结果', '尝试减少桶数量或子聚合层级。']],
    ['initialize', ['初始化聚合', '对比冷、热请求并检查聚合字段基数。']],
    ['load_stored_fields', ['读取存储字段', '检查返回条数、文档大小和读取的字段。']],
    ['load_source', ['读取原文', '检查是否需要返回完整 _source。']],
    ['process', ['处理命中文档', '检查字段提取、高亮或脚本字段的开销。']],
    ['build_leaf_collector', ['准备分段收集器', '检查分段数量和聚合结构。']],
    ['post_collection', ['完成聚合收集', '检查桶数量和延迟执行的子聚合。']],
    ['reduce', ['合并聚合结果', '检查分片与桶数量。']],
    ['term_statistics', ['读取词项统计', '检查查询词数量及展开规模。']],
    ['collection_statistics', ['读取字段统计', '检查参与查询的字段数量。']],
    ['rewrite', ['改写查询', '检查多词展开。']],
    ['next_reader', ['切换分段', '检查分段数量和每段的初始化成本。']]
]);

const actions = new Map(Object.entries({
    term:'精确匹配', terms:'多值匹配', terms_set:'集合匹配', range:'范围筛选',
    match:'全文检索', match_phrase:'短语匹配', match_phrase_prefix:'短语前缀',
    match_bool_prefix:'分词前缀', prefix:'前缀匹配', wildcard:'通配符匹配',
    regexp:'正则匹配', fuzzy:'模糊匹配', exists:'字段存在', ids:'文档编号',
    multi_match:'多字段检索', combined_fields:'跨字段检索', query_string:'查询表达式',
    simple_query_string:'简单查询表达式', geo_distance:'距离过滤', geo_shape:'地理形状',
    geo_polygon:'多边形过滤', geo_bounding_box:'地理矩形', shape:'空间形状',
    function_score:'函数评分', script_score:'脚本评分', script:'脚本过滤',
    match_all:'匹配全部文档', match_none:'不匹配任何文档', knn:'向量近邻',
    rank_feature:'特征评分', distance_feature:'距离评分', span_term:'位置词项',
    intervals:'区间匹配', more_like_this:'相似文本', constant_score:'固定分数过滤',
    dis_max:'取最高匹配分数', boosting:'正负条件评分', nested:'嵌套文档',
    has_child:'查找子文档', has_parent:'查找父文档', percolate:'反向查询匹配', pinned:'置顶文档'
}));

function clauses(body) {
    const result = [];
    const multi = new Set(['multi_match','combined_fields','query_string','simple_query_string','more_like_this']);
    const special = new Set(['function_score','script_score','script','match_all','match_none',
        'constant_score','dis_max','boosting','nested','has_child','has_parent','percolate','pinned']);
    const options = new Set(['boost','_name','distance','distance_type','validation_method','ignore_unmapped',
        'execution','type','relation','strategy','coerce','ignore_malformed','unit','optimize_bbox','format']);
    function visit(value, path) {
        if (!value || typeof value !== 'object') return;
        for (const [type, item] of Object.entries(value)) {
            const location = Array.isArray(value) ? path + '[' + type + ']' : path + '.' + type;
            if (type === 'aggs' || type === 'aggregations') {
                for (const [name, agg] of Object.entries(item || {})) {
                    result.push({ path: location + '.' + name, item: agg, name });
                    visit(agg, location + '.' + name);
                }
                continue;
            }
            if (['params','_source','sort','highlight','suggest','runtime_mappings'].includes(type)) continue;
            if (!actions.has(type) || !item || typeof item !== 'object') {
                visit(item, location);
                continue;
            }
            const clause = {path:location, item:{[type]:item}, type};
            if (special.has(type)) {
                result.push(clause);
                if (['function_score','script_score','constant_score','nested','has_child','has_parent','percolate'].includes(type)) {
                    if (type==='constant_score') visit(item.filter,location+'.filter');
                    else visit(item.query,location+'.query');
                    if (type==='function_score') for (const [i,fn] of (item.functions ?? []).entries()) visit(fn.filter,location+'.functions['+i+'].filter');
                } else if (['dis_max','boosting'].includes(type)) {
                    if (type==='dis_max') visit(item.queries,location+'.queries');
                    else visit(item.positive,location+'.positive');
                    if (type==='boosting') visit(item.negative,location+'.negative');
                }
                continue;
            }
            let fields;
            if (multi.has(type)) fields = item.fields ?? [item.default_field];
            else if (type === 'ids') fields = ['_id'];
            else if (['exists','knn','rank_feature','distance_feature'].includes(type)) fields = [item.field];
            else {
                const keys = Object.keys(item);
                fields = [keys.length === 1 ? keys[0] : keys.find(k => !options.has(k))];
            }
            for (const f of new Set([fields].flat())) {
                if (typeof f !== 'string') continue;
                const field = f.replace(/\^[\d.e+-]+$/i,'');
                const spec = item[field];
                const value = spec?.value ?? spec?.query ?? spec ?? item.query;
                const fieldBoost = f.match(/\^([\d.e+-]+)$/i);
                result.push({...clause,field,value,boost:spec?.boost ?? (fieldBoost ? Number(fieldBoost[1]) : item.boost)});
            }
            if (type === 'knn') visit(item.filter,location+'.filter');
        }
    }
    visit(body,'');
    return result;
}

function patternsFor(title, text) {
    if (/DistanceQuery/.test(title) || text.includes(' +/- ')) return ['geo_distance'];
    if (/PhrasePrefix/.test(title)) return ['match_phrase_prefix','multi_match','query_string'];
    if (/PhraseQuery/.test(title) || text.startsWith('"')) return ['match_phrase','multi_match','match_phrase_prefix','query_string','simple_query_string'];
    if (/PrefixQuery/.test(title) || /\*$/.test(text)) return ['prefix','wildcard','match_bool_prefix','match_phrase_prefix','query_string','simple_query_string','multi_match'];
    if (/Regexp/.test(title) || text.startsWith('/')) return ['regexp','query_string'];
    if (/Wildcard/.test(title) || /[?*]/.test(text)) return ['wildcard','query_string','simple_query_string'];
    if (/Fuzzy/.test(title) || /~\d+$/.test(text)) return ['fuzzy','match','multi_match','query_string'];
    if (/Range/.test(title) || text.startsWith('[')) return ['range','terms','term','geo_bounding_box','geo_shape'];
    if (/TermInSet|PointInSet/.test(title)) return ['terms','terms_set','ids'];
    if (/Exists/.test(title)) return ['exists'];
    return ['term','terms','match','match_bool_prefix','multi_match','combined_fields','query_string','simple_query_string','span_term','ids'];
}

function resolve(candidates, group, title, description, children) {
    const result = (matches, reason, field) => ({matches,reason,field,confidence:!matches.length?'unmapped':matches.length>1?'ambiguous':/查询值吻合|权重推测/.test(reason)?'strong':'probable'});
    if (group === '聚合') return result(candidates.filter(c=>c.name===description),'按聚合名匹配');
    if (!group.startsWith('查询 · ')) return result([], '此操作没有独立查询子句');
    const special = {FunctionScoreQuery:'function_score',ScriptScoreQuery:'script_score',ScriptQuery:'script',
        MatchAllDocsQuery:'match_all',MatchNoDocsQuery:'match_none',DisjunctionMaxQuery:'dis_max'}[title];
    if (special) {
        const matches = candidates.filter(c=>c.type===special);
        if (matches.length) return result(matches,'按执行节点类型推测');
    }
    if (title==='ToParentBlockJoinQuery' || title==='ToChildBlockJoinQuery') {
        const types=title==='ToChildBlockJoinQuery' ? ['has_parent'] : ['nested','has_child'];
        const matches=candidates.filter(c=>types.includes(c.type));
        if (matches.length) return result(matches,'Lucene block-join 查询对应嵌套或 parent/child DSL');
    }
    if (title==='ConstantScoreQuery') {
        const matches=candidates.filter(c=>c.type==='constant_score');
        if (matches.length) return result(matches,'DSL 使用固定分数过滤');
    }
    // A wrapper can cover several fields of the same multi_match clause.
    if (children.length) {
        const first = children[0].matches[0];
        if (first && children.every(r=>r.matches.length===1 && r.matches[0].path===first.path)) {
            const field = children.every(r=>r.field===children[0].field) ? children[0].field : undefined;
            return result([{...first,field}], '所有直接子节点指向同一 DSL 路径',field);
        }
        return result([], '此节点协调多个子操作，无法拆分给单个条件');
    }
    const tokens = [...description.matchAll(/(?:^|[\s(+\-#=|])([\p{L}\p{N}_.@-]+):/gu)];
    const fields = new Set(tokens.map(t=>t[1]));
    if (fields.size > 1) {
        const matches = candidates.filter(c=>fields.has(c.field));
        const paths = new Map(matches.map(c=>[c.path,c]));
        if (paths.size===1 && new Set(matches.map(c=>c.field)).size===fields.size) {
            return result([{...matches[0],field:undefined}], '多个字段指向同一 DSL 路径');
        }
        return result([...paths.values()], '执行描述包含多个字段，无法拆分耗时');
    }
    const field = tokens[0]?.[1] ?? description.match(/field[=:]\s*([^\s,)]+)/)?.[1];
    if (!field) return result([], '执行描述中没有可识别的字段');
    const byField = candidates.filter(c=>c.field===field);
    if (!byField.length) return result([], 'DSL 中没有同名字段，可能经过字段展开或改写',field);
    const text = description.slice(description.indexOf(field+':') + field.length+1).replace(/\)\^[\d.e+-]+$/i,'');
    const types = patternsFor(title,text);
    let matches = byField.filter(c=>{
        if (!types.includes(c.type)) return false;
        if (c.type !== 'multi_match') return true;
        const mode = c.item.multi_match.type ?? 'best_fields';
        if (text.startsWith('"')) return mode === 'phrase' || mode === 'phrase_prefix';
        if (text.endsWith('*')) return mode === 'phrase_prefix' || mode === 'bool_prefix';
        return true;
    });
    let reason = '按字段与执行描述推测';
    if (!matches.length) return result([], '字段相同，但执行类型与 DSL 条件不符', field);
    const exact = matches.filter(c=>c.type==='term' && String(c.value)===text ||
        c.type==='prefix' && c.value+'*'===text || c.type==='wildcard' && c.value===text ||
        c.type==='match_phrase' && text.replace(/~\d+$/,'')==='"'+c.value+'"');
    if (exact.length && matches.every(c=>c.type===exact[0].type || !['match','multi_match','combined_fields','query_string','simple_query_string'].includes(c.type))) {
        matches=exact;
        reason='字段、操作和查询值吻合';
    }
    const boost = description.match(/\)\^([\d.e+-]+)$/i);
    if (boost && matches.length>1 && matches.every(c=>c.boost!=null)) {
        const weighted = matches.filter(c=>Number(c.boost)===Number(boost[1]));
        if (weighted.length) {
            matches=weighted;
            reason='按字段、执行描述和权重推测';
        }
    }
    return result(matches,matches.length>1 ? '多个子句可能产生此节点，耗时单列且只计算一次' : reason,field);
}

function analyze(body, response) {
    const shards = (response?.profile ?? response)?.shards;
    if (!Array.isArray(shards) || !shards.length) throw Error('需要包含 profile.shards 或 shards 数组的响应，请确认已开启 profile。');
    const candidates = clauses(body);
    const rows = [];
    const valid = n => Number.isFinite(n) && n >= 0;
    function add(node, shard, group, depth = 0) {
        const total = node.time_in_nanos;
        if (!valid(total)) throw Error('节点缺少有效的 time_in_nanos。');
        const children = node.children ?? [];
        const residual = total - children.reduce((sum, child) => sum + child.time_in_nanos, 0);
        const breakdown = node.breakdown ?? {};
        const parts = Object.entries(breakdown)
            .filter(([key, value]) => valid(value) && !key.endsWith('_count') && !key.endsWith('_start_time'))
            .sort((a,b) => b[1] - a[1]);
        const description = String(node.description ?? node.reason ?? '');
        const title = String(node.type ?? node.name ?? group);
        const row = {shard,group,depth,total,self:residual < 0 ? null : residual,
            hasChildren:children.length > 0,title,description,parts,breakdown};
        rows.push(row);
        const childRows = children.map(child=>add(child,shard,group,depth+1));
        Object.assign(row,resolve(candidates,group,title,description,childRows));
        return row;
    }
    shards.forEach((s, shard) => {
        function search(entry, i, dfs = false) {
            const suffix = (dfs ? ' · kNN ' : ' · ') + (i + 1);
            for (const q of entry.query ?? []) add(q, shard, '查询' + suffix);
            for (const c of entry.collector ?? []) add(c, shard, '收集器' + suffix);
            if (entry.rewrite_time > 0) add({type: dfs ? '向量搜索' : '查询改写', time_in_nanos: entry.rewrite_time}, shard, (dfs ? '向量搜索' : '查询改写') + suffix);
        }
        (s.searches ?? []).forEach((entry,i) => search(entry,i));
        (s.dfs?.knn ?? []).forEach((entry,i) => search(entry,i,true));
        if (s.dfs?.statistics) add(s.dfs.statistics, shard, 'DFS');
        for (const agg of s.aggregations ?? []) add(agg, shard, '聚合');
        if (s.fetch) add(s.fetch, shard, '取回文档');
    });
    if (!rows.length) throw Error('未找到可分析的计时节点。');
    return { rows, shards, body, took: valid(response.took) ? response.took : null };
}

function phaseTotals(rows) {
    const totals = new Map();
    for (const row of rows) {
        if (row.depth || !row.group.startsWith('查询 · ')) continue;
        for (const [key,time] of row.parts) {
            if (!time) continue;
            const phase = totals.get(key) ?? {key,time:0,count:0};
            phase.time += time;
            const count = row.breakdown[key+'_count'];
            phase.count = phase.count != null && Number.isFinite(count) ? phase.count + count : null;
            totals.set(key,phase);
        }
    }
    return [...totals.values()].sort((a,b)=>b.time-a.time);
}

function rewriteTotals(rows) {
    const entries = rows.filter(r=>r.group.startsWith('查询改写 · ') && r.title==='查询改写');
    return {time:entries.reduce((sum,r)=>sum+r.total,0),count:entries.length,entries};
}

function queryGroups(rows) {
    const groups = new Map();
    for (const r of rows) {
        if (!r.group.startsWith('查询 · ') || r.self == null || !r.self) continue;
        const c = r.matches.length === 1 ? r.matches[0] : null;
        const kind = c ? (r.confidence==='strong'?'高匹配':'可能对应') : r.hasChildren ? '组合操作' : r.matches.length ? '多个候选' : '仅执行节点';
        const key = JSON.stringify([kind,c?.path,r.field,c ? null : r.title,c ? null : r.description]);
        if (!groups.has(key)) groups.set(key,{kind,time:0,peak:r,nodes:[]});
        const g = groups.get(key);
        g.time += r.self;
        g.nodes.push(r);
        if (g.peak.self < r.self) g.peak = r;
    }
    return [...groups.values()].sort((a,b)=>b.time-a.time);
}

if (typeof module !== 'undefined') module.exports = { analyze, queryGroups, phaseTotals, rewriteTotals };
