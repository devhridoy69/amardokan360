"use strict";
const test=require("node:test"),assert=require("node:assert");
const fs=require("node:fs"),path=require("node:path");
const ROOT=path.join(__dirname,"..","..");
const html=fs.readFileSync(path.join(ROOT,"index.html"),"utf8");
const {can,sanitizePerms,preset,PAGES}=require("../src/permissions");

test("Add Product is form-only, Product List is separate list module",()=>{
 assert.match(html,/CRUD\.newproduct=\{[^}]*formOnly:true/);
 assert.match(html,/CRUD\.productlist=\{store:"products",title:"Product List"[^}]*listOnly:true/);
 assert.match(html,/productlist:function\(\)\{return renderCrud\("productlist"\)\}/);
 assert.match(html,/\["Add Product","newproduct"\],\["Product List","productlist"\]/);
 assert.match(html,/productlist:"product list products item list"/);
 // Opening Purchase fields preserved on Add Product form
 assert.match(html,/openingPayment.*Opening Payment \(Optional\)/);
 assert.match(html,/Opening Purchase/);
});
test("productlist permission: legacy inherit, explicit untick wins",()=>{
 assert.equal(PAGES.product.productlist,"vedp");
 const legacy={role:"staff",permissions:{newproduct:["view","edit","delete","print"]}};
 assert.equal(can(legacy,"productlist","view"),true);
 assert.equal(can(legacy,"productlist","delete"),true);
 const explicit={role:"staff",permissions:{newproduct:["view"],productlist:[]}};
 assert.equal(can(explicit,"productlist","view"),false);
 assert.deepEqual(sanitizePerms({productlist:[]},"staff"),{productlist:[]});
 assert.deepEqual(preset("staff").productlist,["view"]);
});
