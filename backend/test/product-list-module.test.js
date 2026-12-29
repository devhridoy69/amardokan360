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
 // Add Product has Discount, not Opening Payment; old Opening
 // Purchase records still keep their badge/print label.
 assert.doesNotMatch(html,/Opening Payment|openingPayment|openingAccount/);
 assert.match(html,/label:editRow\?"Discount Amount":"Discount"/);
 assert.match(html,/Opening Purchase/);
});
test("productlist permission: exact tick only, explicit untick wins",()=>{
 assert.equal(PAGES.product.productlist,"vedp");
 const legacy={role:"staff",permissions:{newproduct:["view","edit","delete","print"]}};
 assert.equal(can(legacy,"productlist","view"),false);
 assert.equal(can(legacy,"productlist","delete"),false);
 const ticked={role:"staff",permissions:{productlist:["view","delete"]}};
 assert.equal(can(ticked,"productlist","view"),true);
 assert.equal(can(ticked,"productlist","delete"),true);
 const explicit={role:"staff",permissions:{newproduct:["view"],productlist:[]}};
 assert.equal(can(explicit,"productlist","view"),false);
 assert.deepEqual(sanitizePerms({productlist:[]},"staff"),{productlist:[]});
 assert.deepEqual(preset("staff").productlist,["view"]);
});
