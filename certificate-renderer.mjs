import fs from 'node:fs/promises';
import path from 'node:path';import {fileURLToPath} from 'node:url';
import {PDFDocument,rgb,pushGraphicsState,popGraphicsState,rectangle,clip,endPath} from 'pdf-lib';
import fontkit from '@pdf-lib/fontkit';
export async function renderCertificate({fullName,number,draft=false,assetDir}){
 if(typeof fullName!=='string'||fullName.length<3||fullName.length>150||/[\x00-\x1f<>]/.test(fullName))throw Error('Invalid full name');
 if(typeof number!=='string'||!/^[A-Z0-9-]{8,64}$/.test(number))throw Error('Invalid certificate number');
 const pdf=await PDFDocument.create();pdf.registerFontkit(fontkit);pdf.setTitle('Сертификат участника КОД 39');pdf.setSubject('День открытых дверей · 6 декабря 2026 года');pdf.setCreator('КОД 39');
 const regular=await pdf.embedFont(await fs.readFile(path.join(assetDir,'Montserrat-Regular.ttf')),{subset:true}),bold=await pdf.embedFont(await fs.readFile(path.join(assetDir,'Montserrat-Bold.ttf')),{subset:true});
 const page=pdf.addPage([595.276,841.89]),W=595.276,H=841.89,k=W/1055;
 const bg=await pdf.embedPng(await fs.readFile(path.join(assetDir,'approved-reference.png')));page.drawImage(bg,{x:0,y:0,width:W,height:H});
 const white=(x,y,w,h)=>page.drawRectangle({x:x*k,y:H-(y+h)*k,width:w*k,height:h*k,color:rgb(1,1,1)});
 white(120,565,820,95);white(113,1160,385,103);white(560,1160,380,103);white(104,1365,820,105);
 const blue=rgb(.08,.13,.24),red=rgb(.74,0,.20);
 function center(text,y,size,font=regular,color=blue){page.drawText(text,{x:(W-font.widthOfTextAtSize(text,size))/2,y:H-y*k,size,font,color})}
 let size=42;while(size>20&&bold.widthOfTextAtSize(fullName,size)>820*k)size--;
 let lines=[fullName];if(bold.widthOfTextAtSize(fullName,size)>820*k){const words=fullName.split(/\s+/);let best=1;for(let i=1;i<words.length;i++)if(Math.abs(words.slice(0,i).join(' ').length-words.slice(i).join(' ').length)<Math.abs(words.slice(0,best).join(' ').length-words.slice(best).join(' ').length))best=i;lines=[words.slice(0,best).join(' '),words.slice(best).join(' ')];size=28;while(size>12&&lines.some(t=>bold.widthOfTextAtSize(t,size)>820*k))size--}
 lines.forEach((text,i)=>center(text,lines.length===1?640:604+i*48,size,bold));
 const boxes=JSON.parse(await fs.readFile(path.join(assetDir,'signature-boxes.json'),'utf8'));
 async function signature(file,x,y,width,height){const source=boxes[file],b=source.box,img=await pdf.embedJpg(await fs.readFile(path.join(assetDir,file)));const scale=Math.min(width/(b[2]-b[0]),height/(b[3]-b[1]))*k;const targetX=x*k+(width*k-(b[2]-b[0])*scale)/2,targetY=H-(y+height)*k+(height*k-(b[3]-b[1])*scale)/2;page.pushOperators(pushGraphicsState(),rectangle(targetX,targetY,(b[2]-b[0])*scale,(b[3]-b[1])*scale),clip(),endPath());page.drawImage(img,{x:targetX-b[0]*scale,y:targetY-(source.height-b[3])*scale,width:source.width*scale,height:source.height*scale});page.pushOperators(popGraphicsState())}
 await signature('plyukhin-original.jpg',150,1167,315,87);await signature('gorbunov-original.jpg',592,1167,315,87);
 center('№ '+number,1435,11,bold,red);
 if(draft)center('ТЕСТОВЫЙ ОБРАЗЕЦ · НЕ ВЫДАН УЧАСТНИКУ',1394,10,bold,red);
 return Buffer.from(await pdf.save());
}
if(process.argv[2]==='--sample'){const assetDir=path.dirname(fileURLToPath(import.meta.url));const bytes=await renderCertificate({fullName:'Тестовый участник',number:'K39-2026-TEST-0001',draft:true,assetDir});await fs.writeFile(process.argv[3],bytes)}
