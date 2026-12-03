// QR version 6-L, byte mode, mask 0. No external runtime service.
function qrMatrix(text){
 const bytes=new TextEncoder().encode(text);if(bytes.length>134)throw Error('QR address is longer than 134 bytes');
 const bits=[],append=(v,n)=>{for(let i=n-1;i>=0;i--)bits.push((v>>>i)&1)};
 append(4,4);append(bytes.length,8);for(const b of bytes)append(b,8);append(0,Math.min(4,1088-bits.length));while(bits.length%8)bits.push(0);
 const data=[];for(let i=0;i<bits.length;i+=8)data.push(bits.slice(i,i+8).reduce((a,b)=>a*2+b,0));for(let i=0;data.length<136;i++)data.push(i%2?0x11:0xec);
 const mul=(x,y)=>{let z=0;for(let i=7;i>=0;i--){z=(z<<1)^((z>>>7)*0x11d);z^=((y>>>i)&1)*x}return z};
 const divisor=Array(18).fill(0);divisor[17]=1;let root=1;for(let i=0;i<18;i++){for(let j=0;j<18;j++){divisor[j]=mul(divisor[j],root);if(j+1<18)divisor[j]^=divisor[j+1]}root=mul(root,2)}
 const rem=block=>{const out=Array(18).fill(0);for(const x of block){const factor=x^out.shift();out.push(0);for(let i=0;i<18;i++)out[i]^=mul(divisor[i],factor)}return out};
 const blocks=[data.slice(0,68),data.slice(68)],ecc=blocks.map(rem),code=[];for(let i=0;i<68;i++)for(let j=0;j<2;j++)code.push(blocks[j][i]);for(let i=0;i<18;i++)for(let j=0;j<2;j++)code.push(ecc[j][i]);
 const n=41,m=Array.from({length:n},()=>Array(n).fill(false)),fixed=Array.from({length:n},()=>Array(n).fill(false));
 const set=(x,y,v)=>{m[y][x]=Boolean(v);fixed[y][x]=true};
 for(let i=0;i<n;i++){set(6,i,i%2===0);set(i,6,i%2===0)}
 for(const [cx,cy]of[[3,3],[n-4,3],[3,n-4]])for(let dy=-4;dy<=4;dy++)for(let dx=-4;dx<=4;dx++){const x=cx+dx,y=cy+dy;if(x>=0&&y>=0&&x<n&&y<n){const d=Math.max(Math.abs(dx),Math.abs(dy));set(x,y,d!==2&&d!==4)}}
 for(let dy=-2;dy<=2;dy++)for(let dx=-2;dx<=2;dx++)set(34+dx,34+dy,Math.max(Math.abs(dx),Math.abs(dy))!==1);
 let f=8,r=f;for(let i=0;i<10;i++)r=(r<<1)^((r>>>9)*0x537);f=((f<<10)|r)^0x5412;const bit=i=>(f>>>i)&1;
 for(let i=0;i<=5;i++)set(8,i,bit(i));set(8,7,bit(6));set(8,8,bit(7));set(7,8,bit(8));for(let i=9;i<15;i++)set(14-i,8,bit(i));for(let i=0;i<8;i++)set(n-1-i,8,bit(i));for(let i=8;i<15;i++)set(8,n-15+i,bit(i));set(8,n-8,1);
 let k=0;for(let right=n-1;right>=1;right-=2){if(right===6)right=5;for(let v=0;v<n;v++){const y=((right+1)&2)===0?n-1-v:v;for(let j=0;j<2;j++){const x=right-j;if(!fixed[y][x]){const value=k<code.length*8?((code[k>>>3]>>>(7-(k&7)))&1):0;m[y][x]=Boolean(value^Number((x+y)%2===0));k++}}}}
 return m;
}
function qrSVG(text){const m=qrMatrix(text),n=m.length+8;let path='';for(let y=0;y<m.length;y++)for(let x=0;x<m.length;x++)if(m[y][x])path+=`M${x+4} ${y+4}h1v1h-1z`;return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${n} ${n}" width="980" height="980" shape-rendering="crispEdges"><rect width="100%" height="100%" fill="white"/><path d="${path}" fill="black"/></svg>`}

window.Kod39PassportQR={qrSVG};
