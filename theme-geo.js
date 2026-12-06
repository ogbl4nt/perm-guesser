/* Geographic filters for start positions, in [latitude, longitude]. */
const ThemeGeo = (() => {
  function inside([lat,lon], ring){
    let result=false;
    for(let i=0,j=ring.length-1;i<ring.length;j=i++){
      const [a,x]=ring[i], [b,y]=ring[j];
      if((x>lon)!==(y>lon) && lat<(b-a)*(lon-x)/(y-x)+a) result=!result;
    }
    return result;
  }
  function segmentDistance([lat,lon],a,b){
    const scale=111195*Math.cos(lat*Math.PI/180);
    const x=(a[1]-lon)*scale,y=(a[0]-lat)*111195;
    const dx=(b[1]-a[1])*scale,dy=(b[0]-a[0])*111195;
    const t=Math.max(0,Math.min(1,-(x*dx+y*dy)/(dx*dx+dy*dy||1)));
    return Math.hypot(x+t*dx,y+t*dy);
  }
  const channel=PERM_ZONE_DATA.water.find(([ring])=>ring.some(([a,b])=>a===58.01307 && b===56.07233));
  function bank(point){
    const [lat,lon]=point;
    if(!channel || lon<56.07 || lon>56.33) return null;
    const hits=[];
    for(const ring of [channel[0],...channel[1]]){
      for(let i=0,j=ring.length-1;i<ring.length;j=i++){
        const [a,x]=ring[i],[b,y]=ring[j];
        if((x>lon)!==(y>lon)) hits.push(a+(lon-x)*(b-a)/(y-x));
      }
    }
    if(hits.length!==2) return null;
    const [south,north]=hits.sort((a,b)=>a-b);
    if(lat>=south && lat<=north) return PermGameZone.contains(point)?'bridge':null;
    if(Math.min(Math.abs(lat-south),Math.abs(lat-north))*111195>500)return null;
    return lat>north?'right':'left';
  }
  function matches(point,group,geometry){
    if(['left','right','bridge'].includes(group))return bank(point)===group;
    if(group==='industry')return inside(point,geometry);
    return segmentDistance(point,...geometry)<=(group==='tram'?40:15);
  }
  return {inside,segmentDistance,bank,matches};
})();
