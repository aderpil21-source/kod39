const fs=require('fs'),path=require('path');let html=fs.readFileSync('public/index.html','utf8');let css=fs.readFileSync('public/portal.css','utf8');const mime={'.png':'image/png','.jpg':'image/jpeg','.svg':'image/svg+xml'},pics={};
const asset=name=>pics[name]??=( 'data:'+mime[path.extname(name)]+';base64,'+fs.readFileSync('public/'+name).toString('base64'));
asset('assets/campus.png');asset('assets/cat-student.png');
css=css.replace(/url\('assets\/campus.png'\)/g,'var(--campus-image)');html=html.replace('<link rel="stylesheet" href="portal.css">','<style>'+css+'</style>');
html=html.replace(/src="(assets\/[^"]+)"/g,(_,name)=>'src="'+asset(name)+'"');
let app=fs.readFileSync('public/portal.js','utf8').replace(/src="(assets\/[^"]+)"/g,(_,name)=>'src="${window.KOD39_PICS[\''+name+'\']}"');
html=html.replace('<script src="admissions.js" defer></script>','').replace('<script src="portal.js" defer></script>','');
html=html.replace('</body>','<script>window.KOD39_PICS='+JSON.stringify(pics)+';document.documentElement.style.setProperty("--campus-image","url("+window.KOD39_PICS["assets/campus.png"]+")");</script><script>'+fs.readFileSync('public/catalog-embedded.js','utf8')+'</script><script>'+fs.readFileSync('public/admissions.js','utf8')+'</script><script>'+app+'</script></body>');
fs.writeFileSync('../outputs/KOD39-Academy-preview.html',html);console.log('Standalone catalogue preview created: '+Buffer.byteLength(html)+' bytes.');
