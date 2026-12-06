// Side Mission ad spots (Google AdSense). OFF: while enabled is false, or client is
// empty, nothing loads, nothing shows and slotHtml() returns ''.
// Never shown in the Android app (AdSense isn't allowed in app WebViews; the app would use AdMob).
(function(){
var ADS={
  enabled:false,   // master switch
  client:'',       // 'ca-pub-XXXXXXXXXXXXXXXX' from AdSense
  slots:{}         // spot name -> AdSense ad unit id, e.g. {roomBottom:'1234567890'}
};
function isNative(){return !!(window.Capacitor&&window.Capacitor.isNativePlatform&&window.Capacitor.isNativePlatform());}
function isOn(){return ADS.enabled&&/^ca-pub-\d{16}$/.test(ADS.client)&&!isNative();}
var loaded=false;
function load(){
  if(loaded)return;loaded=true;
  var st=document.createElement('style');
  st.textContent='.ad-slot{display:block;margin:12px auto;max-width:100%;min-height:90px;text-align:center;overflow:hidden}';
  document.head.appendChild(st);
  var s=document.createElement('script');
  s.async=true;s.crossOrigin='anonymous';
  s.src='https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js?client='+ADS.client;
  document.head.appendChild(s);
}
// HTML for one ad spot, or '' while ads are off or the spot has no unit id.
function slotHtml(name){
  var id=ADS.slots[name];
  if(!isOn()||!id)return '';
  return '<div class="ad-slot" data-ad-name="'+name+'"><ins class="adsbygoogle" style="display:block" data-ad-client="'+ADS.client+'" data-ad-slot="'+id+'" data-ad-format="auto" data-full-width-responsive="true"></ins></div>';
}
// Call once the HTML from slotHtml() is in the page.
function fill(root){
  if(!isOn())return;
  load();
  (root||document).querySelectorAll('ins.adsbygoogle:not([data-sm-filled])').forEach(function(el){
    el.setAttribute('data-sm-filled','1');
    (window.adsbygoogle=window.adsbygoogle||[]).push({});
  });
}
window.SMAds={config:ADS,isOn:isOn,slotHtml:slotHtml,fill:fill};
})();
