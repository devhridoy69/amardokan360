const test=require('node:test'),assert=require('node:assert'),fs=require('fs'),path=require('path');
const root=path.join(__dirname,'../..');
const html=fs.readFileSync(path.join(root,'index.html'),'utf8');
const app=fs.readFileSync(path.join(root,'frontend/public/app.html'),'utf8');
test('POS payment panel right side, tiles, no camera/calculator',()=>{
 assert.strictEqual(html,app);
 assert.match(html,/poslayout/);assert.match(html,/paytiles/);assert.match(html,/App\.posAccount/);
 assert.doesNotMatch(html,/scan-col scan-cam/);assert.doesNotMatch(html,/id="calcBtn"/);
 assert.match(html,/MRP Total/);assert.match(html,/Final Bill/);
});
test('account icon saved end to end',()=>{
 assert.match(html,/accountIconPick/);assert.match(html,/Payment Icon/);
 const api=fs.readFileSync(path.join(root,'frontend/public/api-client.js'),'utf8');
 assert.match(api,/icon: a\.icon/);assert.match(api,/icon: r\.icon/);
 const acc=fs.readFileSync(path.join(root,'backend/src/routes/accounts.js'),'utf8');
 assert.match(acc,/accountIcon\(req\.body\.icon\)/);
 assert.ok(fs.existsSync(path.join(root,'database/migrations/2027-01-01-account-icon.sql')));
});
test('icon data URL not truncated by form sanitize, preview + fallback',()=>{
 // Regression: formValues sanitizeText(v,500) cut the data URL to 500
 // chars, so uploaded icons saved broken and POS tiles showed blank.
 assert.match(html,/f\.type==="iconfile"\)\{v=String\(v\|\|""\);if\(v\.length>400000/);
 assert.match(html,/function payIcon\(icon,size\)/);
 assert.match(html,/payIcon\(a\.icon,44\)/); // POS tile
 assert.match(html,/payIcon\(r\.icon,28\)/); // account list
 assert.match(html,/payIcon\(v,48\)/); // add/edit preview
});
