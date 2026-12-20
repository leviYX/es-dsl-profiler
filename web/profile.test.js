/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const { analyze } = require('./profile');

test('separates inclusive and estimated self time and excludes counts', () => {
    const child = {description:'user.id:7',time_in_nanos:80,breakdown:{advance_count:900,advance:80}};
    const root = {time_in_nanos:100,children:[child]};
    const body = {query:{bool:{filter:[{term:{'user.id':7}},{term:{id:7}}]}}};
    const {rows} = analyze(body,{profile:{shards:[{searches:[{query:[root],rewrite_time:5}]}]}});
    assert.deepEqual(rows.map(r => r.self),[20,80,5]);
    assert.deepEqual(rows[1].parts,[['advance',80]]);
    assert.deepEqual(rows[1].matches.map(c => c.path),['.query.bool.filter[0].term']);
});

test('handles overlapping timers and distinct shards without summing them', () => {
    const agg = {description:'cities',time_in_nanos:10,children:[{time_in_nanos:11}]};
    const {rows,took} = analyze({aggs:{cities:{terms:{field:'city'}}}},
        {shards:[{aggregations:[agg]},{fetch:{time_in_nanos:20}}]});
    assert.equal(took,null);
    assert.equal(rows[0].self,null);
    assert.equal(rows[0].matches[0].name,'cities');
    assert.equal(rows[2].shard,1);
});

test('rejects missing profiles and invalid times', () => {
    assert.throws(() => analyze({},{}),/shards/);
    assert.throws(() => analyze({},{shards:[{fetch:{}}]}),/time_in_nanos/);
});

test('keeps ambiguous same-field clauses after Lucene rewrites', () => {
    const body = {query:{bool:{should:[{match:{message:'search'}},{match:{message:'search logs'}}]}}};
    const query = [{type:'TermQuery',description:'message:search',time_in_nanos:11}];
    const {rows} = analyze(body,{shards:[{searches:[{query}]}]});
    assert.deepEqual(rows[0].matches.map(c => c.path),['.query.bool.should[0].match','.query.bool.should[1].match']);
});

test('recognizes the numeric range wrapper returned by ES 8.16', () => {
    const query = [{type:'IndexOrDocValuesQuery',description:'IndexOrDocValuesQuery(indexQuery=latency_ms:[500 TO 2147483647])',time_in_nanos:123}];
    const {rows} = analyze({query:{range:{latency_ms:{gte:500}}}},{shards:[{searches:[{query}]}]});
    assert.equal(rows[0].matches[0].path,'.query.range');
});

const {queryGroups,phaseTotals,rewriteTotals} = require('./profile');
function queryRows(body,query) {
    return analyze({query:body},{shards:[{searches:[{query}]}]}).rows;
}

test('separates same-field prefix and term and handles a weighted phrase',()=>{
    const should = [{term:{name:{value:'abc def',boost:30}}},{prefix:{name:{value:'abc def',boost:22}}},
        {match_phrase:{text:{query:'abc def',slop:2}}},{multi_match:{fields:['text^14','text.phrase^2'],query:'abc def'}}];
    const nodes=['(name:abc def)^30.0','(name:abc def*)^22.0','(text:"abc def"~2)^10.0','text:abc','text.phrase:def'];
    const rows=queryRows({bool:{should}},nodes.map(description=>({description,type:'BoostQuery',time_in_nanos:10})));
    assert.deepEqual(rows.map(r=>r.matches.map(c=>c.type)),[['term'],['prefix'],['match_phrase'],['multi_match'],['multi_match']]);
    assert.equal(queryGroups(rows).length,5);
});

test('attributes distance filter separately from decay and distance sort',()=>{
    const rows=queryRows({function_score:{query:{geo_distance:{distance:'10km',point:[0,1]}},functions:[{gauss:{point:{scale:'1km'}}}]}},
        [{type:'FunctionScoreQuery',time_in_nanos:23,breakdown:{score:12,score_count:1,advance:11},children:[
            {type:'IndexOrDocValuesQuery',description:'IndexOrDocValuesQuery(indexQuery=point:1,0 +/- 10000.0 meters)',time_in_nanos:11,breakdown:{advance:11}}
        ]}]);
    assert.deepEqual(rows.map(r=>r.matches[0].type),['function_score','geo_distance']);
    assert.deepEqual(phaseTotals(rows),[{key:'score',time:12,count:1},{key:'advance',time:11,count:null}]);
    assert.deepEqual(queryGroups(rows).map(g=>g.time),[12,11]);
});

test('never distributes ambiguous time to multiple clauses or merges unrelated descriptions',()=>{
    const rows=queryRows({bool:{should:[{match:{text:'one'}},{match:{text:'one two'}}]}},
        ['text:one','unknown:a','unknown:b','unknown:b'].map(description=>({type:'TermQuery',description,time_in_nanos:5})));
    assert.equal(rows[0].matches.length,2);
    assert.deepEqual(queryGroups(rows).map(g=>g.time),[10,5,5]);
});

test('propagates a common multi_match path across fields and preserves wrapper self time',()=>{
    const rows=queryRows({multi_match:{fields:['a^3','b'],query:'fox'}},[{type:'DisjunctionMaxQuery',time_in_nanos:12,
        children:['a:fox','b:fox'].map(description=>({type:'TermQuery',description,time_in_nanos:5}))}]);
    assert.equal(rows[0].matches[0].path,'.query.multi_match');
    assert.equal(rows[0].field,undefined);
    assert.deepEqual(queryGroups(rows).map(g=>g.time),[5,5,2]);
});

test('does not fall back to a same-field clause of the wrong operation',()=>{
    const rows=queryRows({match_phrase:{name:'the expected phrase'}},[
        {type:'TermQuery',description:'name:unrelated',time_in_nanos:100}
    ]);
    assert.deepEqual(rows[0].matches,[]);
    assert.match(rows[0].reason,/类型/);
    assert.equal(queryGroups(rows)[0].kind,'仅执行节点');
});

test('keeps search rewrite time separate from DSL clause totals',()=>{
    const {rows}=analyze({query:{prefix:{name:'abc'}}},{profile:{shards:[
        {searches:[{query:[{type:'PrefixQuery',description:'name:abc*',time_in_nanos:100}],rewrite_time:40}]},
        {searches:[{query:[{type:'PrefixQuery',description:'name:abc*',time_in_nanos:200}],rewrite_time:60}]}
    ]}});
    const rewrites=rewriteTotals(rows);
    assert.equal(rewrites.time,100);
    assert.equal(rewrites.count,2);
    assert.equal(queryGroups(rows).reduce((n,g)=>n+g.time,0),300);
});

test('uses per-field boosts to distinguish multi_match expansions',()=>{
    const rows=queryRows({multi_match:{fields:['name^14','name^8'],query:'foo bar'}},[
        {type:'BoostQuery',description:'(name:foo)^14.0',time_in_nanos:10},
        {type:'BoostQuery',description:'(name:bar)^8.0',time_in_nanos:10}
    ]);
    assert.deepEqual(rows.map(r=>r.matches[0].boost),[14,8]);
});

test('retains function_score filters and aggregation filter clauses',()=>{
    const dsl={query:{function_score:{query:{match_all:{}},functions:[{filter:{term:{kind:'pinned'}},weight:2}]}},
        aggs:{filtered:{filter:{term:{visibility:'public'}},aggs:{count:{value_count:{field:'id'}}}}}};
    const rows=queryRows(dsl,[{type:'TermQuery',description:'kind:pinned',time_in_nanos:10}]);
    assert.equal(rows[0].matches[0].path,'.query.query.function_score.functions[0].filter.term');
    const candidates=require('./profile').analyze(dsl,{shards:[{searches:[{query:[{type:'TermQuery',description:'visibility:public',time_in_nanos:10}]}]}]}).rows;
    assert.equal(candidates[0].matches[0].path,'.aggs.filtered.filter.term');
});

test('attributes nested joins and dis_max wrappers by DSL type',()=>{
    const rows=queryRows({bool:{must:[{nested:{path:'items',query:{term:{'items.id':'1'}}}},
        {dis_max:{queries:[{term:{name:'a'}},{prefix:{name:'ab'}}]}}]}},[
        {type:'ToParentBlockJoinQuery',time_in_nanos:30},
        {type:'DisjunctionMaxQuery',time_in_nanos:30}
    ]);
    assert.equal(rows[0].matches[0].type,'nested');
    assert.equal(rows[1].matches[0].type,'dis_max');
});
