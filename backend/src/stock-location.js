'use strict';
/* Separate stock balances (owner rule):
   - warehouse_stock is its OWN balance. It decreases ONLY when stock
     is sent/transferred out of the warehouse to a branch (or another
     warehouse). POS sale / sale return / exchange never touch it.
   - branch_stock decreases on sale, increases on warehouse send and
     on purchase received into the branch.
   - purchase received into a warehouse increases warehouse_stock only.
   - rack assignment qty is a location allocation INSIDE one warehouse:
     sum(assignments in warehouse) <= warehouse_stock for that product.
   Total stock = branch_stock sum + warehouse_stock sum. */
const {q,one}=require('./db');
const {bad,HttpError}=require('./helpers');

async function branchQty(conn,branchId,productId){
 const r=await one(`SELECT qty FROM branch_stock
  WHERE branch_id=? AND product_id=? FOR UPDATE`,[branchId,productId],conn);
 return r?Number(r.qty):0;
}
async function warehouseQty(conn,warehouseId,productId){
 const r=await one(`SELECT qty FROM warehouse_stock
  WHERE warehouse_id=? AND product_id=? FOR UPDATE`,
  [warehouseId,productId],conn);
 return r?Number(r.qty):0;
}
async function addBranchStock(conn,branchId,productId,delta,discount){
 delta=Number(delta);
 if(!Number.isFinite(delta))throw bad('Invalid stock quantity');
 if(delta<0){ // stock can never go negative, whatever the caller checked
  const cur=await branchQty(conn,branchId,productId);
  if(cur+delta<-0.0001)
   throw new HttpError(400,cur<=0?'OUT_OF_STOCK':'NOT_ENOUGH_STOCK',
    `Not enough branch stock — available ${Math.max(0,cur)}, requested ${-delta}`,
    {product_id:productId,branch_id:branchId,
     available:Math.max(0,cur),requested:-delta});}
 await q(`INSERT INTO branch_stock(branch_id,product_id,qty,discount)
  VALUES(?,?,?,?) ON DUPLICATE KEY UPDATE qty=qty+VALUES(qty)
  ${discount!==undefined?',discount=VALUES(discount)':''}`,
  [branchId,productId,delta,discount||0],conn);
}
async function addWarehouseStock(conn,warehouseId,branchId,productId,delta){
 delta=Number(delta);
 if(!Number.isFinite(delta))throw bad('Invalid stock quantity');
 if(delta<0){
  const cur=await warehouseQty(conn,warehouseId,productId);
  if(cur+delta<-0.0001)
   throw new HttpError(400,cur<=0?'OUT_OF_STOCK':'NOT_ENOUGH_STOCK',
    `Not enough warehouse stock — available ${Math.max(0,cur)}, requested ${-delta}`,
    {product_id:productId,warehouse_id:warehouseId,
     available:Math.max(0,cur),requested:-delta});}
 await q(`INSERT INTO warehouse_stock(warehouse_id,product_id,branch_id,qty)
  VALUES(?,?,?,?) ON DUPLICATE KEY UPDATE qty=qty+VALUES(qty),
  branch_id=VALUES(branch_id)`,
  [warehouseId,productId,branchId,delta],conn);
}
/* Reduce rack assignments inside a warehouse after warehouse stock
   leaves (send/transfer/damage/delete of a warehouse purchase), so
   rack qty never exceeds the warehouse balance. Largest first. */
async function capRackAssignments(conn,warehouseId,productId){
 const cuts=[];
 const wh=await warehouseQty(conn,warehouseId,productId);
 const rows=await q(`SELECT id,qty FROM product_rack_assignments
  WHERE warehouse_id=? AND product_id=? AND qty>0
  ORDER BY qty DESC,id FOR UPDATE`,[warehouseId,productId],conn);
 let assigned=rows.reduce((a,r)=>a+Number(r.qty),0);
 for(const r of rows){
  if(assigned<=wh+0.0001)break;
  const cut=Math.min(Number(r.qty),assigned-wh);
  await q(`UPDATE product_rack_assignments SET qty=qty-? WHERE id=?`,
   [cut,r.id],conn);
  cuts.push({id:Number(r.id),qty:cut});
  assigned-=cut;
 }
 return cuts;
}
/* Undo capRackAssignments cuts exactly (transfer cancel restock), so
   rack allocation never leaks away on dispatch+cancel. */
async function restoreRackAssignments(conn,cuts){
 for(const c of cuts||[]){
  if(!c||!(Number(c.qty)>0))continue;
  await q(`UPDATE product_rack_assignments SET qty=qty+? WHERE id=?`,
   [Number(c.qty),Number(c.id)],conn);
 }
}
/* Move stock out of a warehouse into a branch (direct send): warehouse
   minus, branch plus, total unchanged. Throws clear stock error. */
async function sendWarehouseToBranch(conn,{warehouse,branchId,items}){
 // Duplicate product lines are judged and moved on their SUM, so
 // two lines that each fit alone cannot together drive stock negative.
 const merged=new Map();
 for(const it of items||[]){
  const pid=Number(it.product_id),qty=Number(it.qty);
  if(!pid||!(qty>0))throw bad('Invalid quantity');
  const cur=merged.get(pid)||{...it,product_id:pid,qty:0};
  cur.qty+=qty;merged.set(pid,cur);}
 items=[...merged.values()].sort((a,b)=>a.product_id-b.product_id);
 for(const it of items){
  const avail=await warehouseQty(conn,warehouse.id,it.product_id);
  if(avail<Number(it.qty)-0.0001)
   throw new HttpError(400,avail<=0?'OUT_OF_STOCK':'NOT_ENOUGH_STOCK',
    `Not enough warehouse stock for ${it.product_name} — available ${avail}, requested ${Number(it.qty)}`,
    {product_id:it.product_id,product_name:it.product_name,
     available:avail,requested:Number(it.qty)});
 }
 const snaps={};
 for(const it of items){
  const srcBefore=await warehouseQty(conn,warehouse.id,it.product_id);
  const dstBefore=await branchQty(conn,branchId,it.product_id);
  await addWarehouseStock(conn,warehouse.id,warehouse.branch_id,
   it.product_id,-Number(it.qty));
  await addBranchStock(conn,branchId,it.product_id,Number(it.qty));
  const cuts=await capRackAssignments(conn,warehouse.id,it.product_id);
  snaps[it.product_id]={source_before:srcBefore,
   source_after:srcBefore-Number(it.qty),dest_before:dstBefore,
   dest_after:dstBefore+Number(it.qty),rack_restore:cuts};
 }
 return snaps;
}
module.exports={branchQty,warehouseQty,addBranchStock,addWarehouseStock,
 capRackAssignments,restoreRackAssignments,sendWarehouseToBranch};
