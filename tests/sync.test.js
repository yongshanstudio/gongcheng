// 執行：node --test tests/*.test.js
const test=require('node:test'),A=require('node:assert');
const {canon,merge3,uid}=require('../sync.js');
const c=x=>JSON.parse(JSON.stringify(x));
const m=(b,x,y)=>merge3(b,c(x),c(y));
test('鍵順序不同視為相同',()=>A.equal(canon({a:1,b:{c:2,d:3}}),canon({b:{d:3,c:2},a:1})));
test('改不同欄位都保留',()=>A.deepEqual(m({p:0,o:'王'},{p:5,o:'王'},{p:0,o:'李'}),{p:5,o:'李'}));
test('改同一欄位以本機為準',()=>A.deepEqual(m({p:0},{p:5},{p:7}),{p:5}));
test('本機沒改就用雲端',()=>A.deepEqual(m({p:0},{p:0},{p:7}),{p:7}));
test('兩邊各新增一期請款都保留',()=>A.deepEqual(m({v:[{id:1}]},{v:[{id:1},{id:2}]},{v:[{id:1},{id:3}]}).v.map(x=>x.id),[1,3,2]));
test('對方刪除、本機沒改 → 刪除',()=>A.deepEqual(m([{id:1,a:1},{id:2}],[{id:1,a:1},{id:2}],[{id:2}]),[{id:2}]));
test('對方刪除、本機有改 → 保留',()=>A.deepEqual(m([{id:1,a:1}],[{id:1,a:2}],[]),[{id:1,a:2}]));
test('本機刪除、對方沒改 → 刪除',()=>A.deepEqual(m([{id:1,a:1},{id:2}],[{id:2}],[{id:1,a:1},{id:2}]),[{id:2}]));
test('照片清單各自增刪',()=>A.deepEqual(m(['a','b'],['b','c'],['a','b','d']),['b','d','c']));
test('保留物件參考',()=>{const x={v:[{id:1,a:1}]},r=x.v[0];merge3({v:[{id:1,a:1}]},x,{v:[{id:1,a:1,b:2}]});A.equal(x.v[0],r);A.equal(r.b,2)});
test('連續 5000 個編號不重複',()=>A.equal(new Set(Array.from({length:5000},uid)).size,5000));
test('編號重複的舊清單不會漏項目',()=>A.equal(m([{id:1,a:1},{id:1,a:2}],[{id:1,a:1},{id:1,a:2},{id:3}],[{id:1,a:1}]).length,3));
