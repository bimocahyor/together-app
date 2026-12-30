import { Capacitor, registerPlugin } from '@capacitor/core';
import { LocalNotifications } from '@capacitor/local-notifications';

const TogetherLocation = registerPlugin('TogetherLocation');
window.TogetherNative = Object.freeze({ TogetherLocation, LocalNotifications });

(() => {
  const KEY='together_demo_v2';
  const supabase = window.supabase.createClient(
    window.TOGETHER_SUPABASE_CONFIG.url,
    window.TOGETHER_SUPABASE_CONFIG.publishableKey,
    { auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true } }
  );
  let currentUser=null,currentCoupleId=null,activeRole=null,realtimeChannel=null,pairingChannel=null,syncTimer=null,sharedDataPollTimer=null,lastCloudUpdatedAt=0,authMode='signin',lastInviteCode='';
  let locationChannel=null,locationPollTimer=null,locationHeartbeatTimer=null,watchId=null,liveMap=null,liveMarkers={},liveLocations={A:null,B:null},lastLocalFix=null,lastLocationWriteAt=0,locationWriteChain=Promise.resolve(),locationSchemaWarned=false;
  let locationResumeAttempted=false,nativeTrackingActive=false,nativeStatusTimer=null;
  const questions=[
    'Hal sederhana apa yang akhir-akhir ini membuatmu merasa disayangi?',
    'Apa satu impian yang ingin sekali kita wujudkan bersama?',
    'Kapan terakhir kali kamu merasa benar-benar didengarkan?',
    'Kebiasaan kecil apa dariku yang diam-diam kamu sukai?',
    'Hal apa yang ingin kamu pelajari atau coba bersamaku?',
    'Apa arti rumah yang nyaman menurutmu?',
    'Bagaimana cara terbaik menenangkanmu saat hari sedang berat?',
    'Kenangan masa kecil apa yang ingin kamu ceritakan lebih banyak?',
    'Apa hal yang membuatmu merasa aman dalam sebuah hubungan?',
    'Kalau punya satu hari bebas tanpa agenda, bagaimana kamu ingin menghabiskannya?'
  ];
  const would=['Liburan ke pantai atau kabin di pegunungan?','Makan malam romantis atau road trip spontan?','Masak bersama atau mencoba restoran baru?','Sunrise date atau stargazing malam hari?','Kota yang ramai atau tempat tenang di alam?'];
  const defaults=()=>({names:{A:'Partner A',B:'Partner B'},relationshipDate:'',theme:'#a47e78',dark:false,checkins:{},moods:{},answers:{},choices:{},kindNotes:[],memories:[],goal:{name:'Nikah',target:20000000,entries:[]}});
  let state=defaults();
  function mergeState(value){const base=defaults(),incoming=value&&typeof value==='object'?value:{};return {...base,...incoming,names:{...base.names,...(incoming.names||{})},goal:{...base.goal,...(incoming.goal||{}),entries:Array.isArray(incoming.goal?.entries)?incoming.goal.entries:[]}}}
  function pairCacheKey(){return currentCoupleId?'together_pair_'+currentCoupleId:null}
  function cachePairState(){const key=pairCacheKey();if(key)localStorage.setItem(key,JSON.stringify(state))}
  let cloudSyncChain=Promise.resolve();
  async function syncToCloud(){
    if(!currentCoupleId||!currentUser)return;
    const coupleId=currentCoupleId;
    const snapshot=JSON.parse(JSON.stringify(state));
    cloudSyncChain=cloudSyncChain.then(async()=>{
      if(coupleId!==currentCoupleId||!currentUser)return;
      const {error}=await supabase.rpc('merge_couple_data',{p_payload:snapshot});
      if(error){
        console.error('Together cloud sync failed:',error);
        toast('Sinkronisasi gagal: '+error.message);
        return;
      }
      cachePairState();
    }).catch(error=>{console.error(error);toast('Sinkronisasi tertunda. Periksa koneksi internet.')});
    return cloudSyncChain;
  }
  function save(){cachePairState();render();if(currentCoupleId){clearTimeout(syncTimer);syncTimer=setTimeout(()=>syncToCloud(),250)}}
  function todayKey(){const d=new Date();return d.getFullYear()+'-'+String(d.getMonth()+1).padStart(2,'0')+'-'+String(d.getDate()).padStart(2,'0')}
  function money(n){return new Intl.NumberFormat('id-ID',{style:'currency',currency:'IDR',maximumFractionDigits:0}).format(n||0)}
  function esc(s){return String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]))}
  function toast(s){const t=document.getElementById('toast');t.textContent=s;t.classList.add('show');setTimeout(()=>t.classList.remove('show'),2400)}


  function locationPreferenceKey(){
    return currentCoupleId&&currentUser?'together_location_optin_'+currentCoupleId+'_'+currentUser.id:null;
  }
  function setLocationPreference(enabled){
    const keys=[locationPreferenceKey(),nativeLocationPreferenceKey()].filter(Boolean);
    for(const key of keys){try{if(enabled)localStorage.setItem(key,'1');else localStorage.removeItem(key)}catch(error){}}
  }
  async function resumeLocationIfPermitted(){
    if(locationResumeAttempted||!currentCoupleId||!currentUser||isLocationSharingActive())return;
    if(isAndroidNative()){
      locationResumeAttempted=true;
      const key=nativeLocationPreferenceKey();let remembered=false;
      try{remembered=localStorage.getItem(key)==='1'}catch(error){}
      if(!remembered)return;
      try{
        const tracking=await window.TogetherNative.TogetherLocation.isTracking();
        const saved=await window.TogetherNative.TogetherLocation.getSession();
        if(saved?.userStopped){
          try{localStorage.removeItem(key)}catch(error){}
          document.getElementById("locationStatus").textContent="Berbagi lokasi sebelumnya dimatikan dari notifikasi.";
          return;
        }
        if(tracking?.running){
          if(saved?.accessToken&&saved?.refreshToken)await supabase.auth.setSession({access_token:saved.accessToken,refresh_token:saved.refreshToken});
          nativeTrackingActive=true;renderLiveLocations();startNativeStatusMonitor();
          const sessionResult=await supabase.auth.getSession();
          if(sessionResult.data?.session)await syncNativeCredentials(sessionResult.data.session);
          document.getElementById('locationStatus').textContent='Layanan lokasi Android tetap aktif di latar belakang.';
          return;
        }
        const permission=await window.TogetherNative.TogetherLocation.checkLocationPermission();
        if(permission?.granted){await startNativeLocationSharing(true);return;}
        document.getElementById('locationStatus').textContent='Izin lokasi perlu diaktifkan kembali. Tekan tombol untuk melanjutkan.';
      }catch(error){document.getElementById('locationStatus').textContent='Tidak dapat memulihkan layanan lokasi. Tekan tombol untuk mencoba lagi.';}
      return;
    }
    const key=locationPreferenceKey();
    if(!key)return;
    let remembered=false;
    try{remembered=localStorage.getItem(key)==='1'}catch(error){}
    if(!remembered)return;
    locationResumeAttempted=true;
    if(!navigator.geolocation){
      document.getElementById('locationStatus').textContent='Browser tidak mendukung lokasi. Aktifkan secara manual pada perangkat lain.';
      return;
    }
    if(!navigator.permissions||!navigator.permissions.query){
      document.getElementById('locationStatus').textContent='Pernah berbagi lokasi. Tekan Aktifkan lokasi saya untuk melanjutkan.';
      return;
    }
    try{
      const permission=await navigator.permissions.query({name:'geolocation'});
      if(permission.state==='granted'){
        document.getElementById('locationStatus').textContent='Memulihkan berbagi lokasi sebelumnya...';
        startLocationSharing(true);
      }else if(permission.state==='prompt'){
        document.getElementById('locationStatus').textContent='Untuk melanjutkan, tekan Aktifkan lokasi saya dan izinkan GPS.';
      }else{
        setLocationPreference(false);
        document.getElementById('locationStatus').textContent='Izin lokasi ditolak. Ubah izin GPS browser, lalu aktifkan kembali.';
      }
    }catch(error){
      document.getElementById('locationStatus').textContent='Tekan Aktifkan lokasi saya untuk melanjutkan berbagi.';
    }
  }

  function isAndroidNative(){return !!(Capacitor.isNativePlatform()&&Capacitor.getPlatform()==='android'&&window.TogetherNative?.TogetherLocation)}
  function isLocationSharingActive(){return watchId!==null||nativeTrackingActive}
  function nativeLocationPreferenceKey(){return currentCoupleId&&currentUser?'together_native_location_'+currentCoupleId+'_'+currentUser.id:null}
  async function syncNativeCredentials(session){
    if(!isAndroidNative()||!session?.access_token||!session?.refresh_token||!currentUser||!currentCoupleId||!activeRole)return;
    const expiresAt=(session.expires_at||Math.floor(Date.now()/1000)+3600)*1000;
    await window.TogetherNative.TogetherLocation.updateCredentials({supabaseUrl:window.TOGETHER_SUPABASE_CONFIG.url,publishableKey:window.TOGETHER_SUPABASE_CONFIG.publishableKey,accessToken:session.access_token,refreshToken:session.refresh_token,expiresAt,userId:currentUser.id,coupleId:currentCoupleId,role:activeRole});
  }
  async function startNativeLocationSharing(isResume){
    if(!isAndroidNative())return false;
    if(!currentCoupleId||!currentUser||!activeRole){toast('Hubungkan akun dengan ruang pasangan terlebih dahulu.');return false;}
    const button=document.getElementById('locationBtn');if(button)button.disabled=true;
    try{
      const {data,error}=await supabase.auth.getSession();
      if(error||!data?.session)throw new Error('Sesi login tidak tersedia. Silakan login kembali.');
      const session=data.session;
      const notifications=window.TogetherNative.LocalNotifications;
      if(notifications){try{const status=await notifications.checkPermissions();if(status?.display!=='granted')await notifications.requestPermissions()}catch(error){toast('Izinkan notifikasi agar status berbagi lokasi dapat terlihat.')}}
      const nativeResult=await window.TogetherNative.TogetherLocation.startTracking({supabaseUrl:window.TOGETHER_SUPABASE_CONFIG.url,publishableKey:window.TOGETHER_SUPABASE_CONFIG.publishableKey,accessToken:session.access_token,refreshToken:session.refresh_token,expiresAt:(session.expires_at||Math.floor(Date.now()/1000)+3600)*1000,userId:currentUser.id,coupleId:currentCoupleId,role:activeRole});
      if(!nativeResult?.running)throw new Error('Android belum mengonfirmasi layanan lokasi berjalan. Coba lagi setelah memeriksa izin GPS.');
      nativeTrackingActive=true;
      try{const key=nativeLocationPreferenceKey();if(key)localStorage.setItem(key,'1')}catch(error){}
      setLocationPreference(true);
      const status=await window.TogetherNative.TogetherLocation.getStatus();
      if(status?.lastUploadStatus>=200&&status.lastUploadStatus<300){
        document.getElementById('locationStatus').textContent='GPS aktif dan koordinat berhasil dikirim ke Supabase.';
      }else if(status?.lastUploadStatus!==0){
        document.getElementById('locationStatus').textContent='Pengiriman lokasi gagal (kode '+status.lastUploadStatus+'): '+(status.lastUploadError||'Periksa sesi Supabase.');
      }else if(status?.lastFixAt){
        document.getElementById('locationStatus').textContent='Koordinat GPS sudah diperoleh. Memeriksa penyimpanan server...';
      }else{
        document.getElementById('locationStatus').textContent='Layanan Android berjalan, tetapi belum memperoleh koordinat GPS.';
      }
      startNativeStatusMonitor();
      await refreshLiveLocations();
      renderLiveLocations();
      if(!isResume)toast('Layanan Android aktif. Menunggu koordinat pertama; peta akan diperbarui otomatis setelah server menerimanya.');
      return true;
    }catch(error){nativeTrackingActive=false;document.getElementById('locationStatus').textContent=error?.message||'Gagal memulai layanan lokasi Android.';toast(error?.message||'Gagal memulai layanan lokasi Android.');return false;}
    finally{if(button)button.disabled=!currentCoupleId;renderLiveLocations();}
  }
  async function refreshNativeLocationStatus(){
    if(!isAndroidNative()||!nativeTrackingActive||!currentCoupleId)return;
    try{
      const status=await window.TogetherNative.TogetherLocation.getStatus();
      if(!status?.running){
        nativeTrackingActive=false;
        if(nativeStatusTimer){clearInterval(nativeStatusTimer);nativeStatusTimer=null}
        document.getElementById('locationStatus').textContent='Layanan Android berhenti. Tekan aktifkan untuk mencoba lagi.';
      }else if(status.lastUploadStatus>=200&&status.lastUploadStatus<300){
        document.getElementById('locationStatus').textContent='GPS aktif · koordinat berhasil dikirim ke server.';
      }else if(status.lastUploadStatus!==0){
        document.getElementById('locationStatus').textContent='GPS ditemukan, tetapi pengiriman gagal (kode '+status.lastUploadStatus+'): '+(status.lastUploadError||'Periksa sesi dan izin Supabase.');
      }else if(!status.lastFixAt){
        document.getElementById('locationStatus').textContent='Layanan Android aktif, tetapi belum mendapat GPS fix. Pastikan izin Lokasi presisi aktif, matikan mode hemat baterai sementara, lalu tunggu di area terbuka.';
      }else{
        document.getElementById('locationStatus').textContent='Koordinat ditemukan ('+(status.lastProvider||'GPS')+', akurasi '+(status.lastAccuracy>=0?Math.round(status.lastAccuracy)+' m':'—')+'). Menunggu konfirmasi server.';
      }
      if(status?.lastFixAt){
        await refreshLiveLocations();
        if(status.lastUploadStatus>=200&&status.lastUploadStatus<300&&!liveLocations[activeRole]){
          document.getElementById('locationStatus').textContent='Server menerima pengiriman, tetapi titik belum terbaca. Periksa RLS/tabel couple_locations di Supabase.';
        }
      }
    }catch(error){console.warn('Native location status unavailable',error)}
  }
  function startNativeStatusMonitor(){
    if(nativeStatusTimer)clearInterval(nativeStatusTimer);
    refreshNativeLocationStatus();
    nativeStatusTimer=setInterval(refreshNativeLocationStatus,8000);
  }
  function locationRecordIsLive(row){
    if(!row||!row.is_sharing||!row.updated_at)return false;
    const stamp=Date.parse(row.updated_at);
    return Number.isFinite(stamp)&&(Date.now()-stamp)<=90000;
  }
  function locationAgeLabel(timestamp){
    if(!timestamp)return 'belum tersedia';
    const seconds=Math.max(0,Math.floor((Date.now()-Date.parse(timestamp))/1000));
    if(!Number.isFinite(seconds))return 'waktu tidak diketahui';
    if(seconds<45)return 'baru saja';
    if(seconds<3600)return Math.floor(seconds/60)+' menit lalu';
    if(seconds<86400)return Math.floor(seconds/3600)+' jam lalu';
    return Math.floor(seconds/86400)+' hari lalu';
  }
  function ensureLiveMap(){
    const element=document.getElementById('liveMap');
    if(!element)return;
    if(!window.L){
      element.innerHTML='<div style="padding:22px;font-size:12px;color:#777">Peta tidak dapat dimuat. Periksa koneksi internet atau pemblokir konten.</div>';
      return;
    }
    if(!liveMap){
      liveMap=L.map(element,{scrollWheelZoom:false}).setView([-2.5,118],4);
      L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png',{
        maxZoom:19,
        attribution:'&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a> contributors'
      }).addTo(liveMap);
    }
  }
  function markerIcon(role,isLive){
    return L.divIcon({
      className:'live-map-icon',
      html:'<div class="live-map-pin '+(isLive?'is-live':'is-off')+'"><span>'+role+'</span></div>',
      iconSize:[38,44],
      iconAnchor:[19,42]
    });
  }
  function renderLocationPerson(role,row){
    const card=document.getElementById('locationPerson'+role);
    if(!card)return;
    const name=esc(state.names[role]||('Partner '+role));
    const avatarClass=role==='B'?'location-role-avatar role-b':'location-role-avatar';
    if(!row){
      card.innerHTML='<div class="location-person-head"><div class="location-person-name"><span class="'+avatarClass+'">'+role+'</span><div><strong>'+name+'</strong><small>Belum mengirim lokasi</small></div></div><span class="loc-badge off">BELUM AKTIF</span></div><div class="location-coordinates">Titik lokasi akan muncul setelah perangkat ini mengaktifkan berbagi lokasi.</div>';
      return;
    }
    const active=locationRecordIsLive(row);
    const badge=active?'LIVE':(row.is_sharing?'SINYAL TERPUTUS':'NONAKTIF');
    const lat=Number(row.latitude),lng=Number(row.longitude);
    const coords=Number.isFinite(lat)&&Number.isFinite(lng)?lat.toFixed(6)+', '+lng.toFixed(6):'Koordinat tidak tersedia';
    const speed=Number.isFinite(Number(row.speed_kmh))&&row.speed_kmh!==null?Number(row.speed_kmh).toFixed(1)+' km/jam':'—';
    const accuracy=Number.isFinite(Number(row.accuracy_m))&&row.accuracy_m!==null?'±'+Math.round(Number(row.accuracy_m))+' m':'—';
    const updated=row.updated_at?new Date(row.updated_at).toLocaleTimeString('id-ID',{hour:'2-digit',minute:'2-digit',second:'2-digit'})+' · '+locationAgeLabel(row.updated_at):'—';
    card.innerHTML='<div class="location-person-head"><div class="location-person-name"><span class="'+avatarClass+'">'+role+'</span><div><strong>'+name+'</strong><small>'+(active?'Berbagi lokasi live':(row.is_sharing?'Sinyal terakhir terdeteksi':'Berbagi lokasi dimatikan'))+'</small></div></div><span class="loc-badge '+(active?'live':'off')+'">'+badge+'</span></div><div class="location-coordinates"><b>Koordinat</b><br>'+coords+'<br><span>Diperbarui '+updated+'</span></div><div class="location-measures"><div class="location-measure"><small>KECEPATAN GPS</small><strong>'+speed+'</strong></div><div class="location-measure"><small>AKURASI GPS</small><strong>'+accuracy+'</strong></div></div>';
  }
  function renderLiveLocations(){
    const button=document.getElementById('locationBtn');
    const status=document.getElementById('locationStatus');
    const dot=document.getElementById('locationDot');
    const connection=document.getElementById('locationConnectionStatus');
    const sharingActive=isLocationSharingActive();
    if(button){
      button.disabled=!currentCoupleId||!activeRole;
      button.textContent=sharingActive?'Matikan lokasi saya':'Aktifkan lokasi saya';
    }
    if(status){
      if(nativeTrackingActive)status.textContent='Layanan lokasi Android aktif di latar belakang.';
      else if(watchId!==null)status.textContent='Lokasi perangkat ini sedang dikirim secara live.';
      else if(activeRole&&liveLocations[activeRole])status.textContent='Berbagi tidak berjalan di perangkat ini. Aktifkan kembali untuk melanjutkan.';
      else status.textContent=currentCoupleId?'Belum ada lokasi dari perangkat ini.':'Hubungkan akun dengan pasangan terlebih dahulu.';
    }
    if(dot)dot.classList.toggle('on',sharingActive);
    if(connection)connection.textContent=currentCoupleId?'Ruang terhubung · Partner '+(activeRole||'—'):'Menunggu ruang pasangan';
    renderLocationPerson('A',liveLocations.A);
    renderLocationPerson('B',liveLocations.B);
    const togetherPage=document.getElementById('page-together');
    if(!liveMap&&togetherPage&&togetherPage.classList.contains('active'))ensureLiveMap();
    if(!liveMap||!window.L)return;
    const newMarkers=[];
    ['A','B'].forEach(role=>{
      const row=liveLocations[role];
      if(!row)return;
      const lat=Number(row.latitude),lng=Number(row.longitude);
      if(!Number.isFinite(lat)||!Number.isFinite(lng)||Math.abs(lat)>90||Math.abs(lng)>180)return;
      const active=locationRecordIsLive(row);
      const name=esc(state.names[role]||('Partner '+role));
      const popup='<b>'+name+'</b><br>'+(active?'Lokasi sedang dibagikan':'Lokasi tidak aktif')+'<br>'+lat.toFixed(6)+', '+lng.toFixed(6);
      if(!liveMarkers[role]){
        liveMarkers[role]=L.marker([lat,lng],{icon:markerIcon(role,active)}).addTo(liveMap);
        liveMarkers[role].bindTooltip('Partner '+role,{permanent:true,direction:'top',offset:[0,-35],className:'live-map-label'});
        newMarkers.push([lat,lng]);
      }else{
        liveMarkers[role].setLatLng([lat,lng]);
        liveMarkers[role].setIcon(markerIcon(role,active));
        liveMarkers[role].setTooltipContent('Partner '+role);
      }
      liveMarkers[role].bindPopup(popup);
    });
    if(newMarkers.length){
      const points=['A','B'].filter(role=>liveMarkers[role]).map(role=>liveMarkers[role].getLatLng());
      if(points.length===1)liveMap.setView(points[0],16);
      else if(points.length>1)liveMap.fitBounds(L.latLngBounds(points),{padding:[34,34],maxZoom:15});
    }
  }
  async function refreshLiveLocations(){
    if(!currentCoupleId)return;
    const {data,error}=await supabase.from('couple_locations')
      .select('user_id,couple_id,role,latitude,longitude,accuracy_m,speed_kmh,heading_deg,is_sharing,updated_at')
      .eq('couple_id',currentCoupleId);
    if(error){
      if(!locationSchemaWarned){
        locationSchemaWarned=true;
        toast('Aktifkan tabel lokasi dengan menjalankan supabase/location-live.sql di Supabase SQL Editor.');
      }
      renderLiveLocations();
      return;
    }
    const next={A:null,B:null};
    (data||[]).forEach(row=>{if(row.role==='A'||row.role==='B')next[row.role]=row});
    liveLocations=next;
    renderLiveLocations();
  }
  supabase.auth.onAuthStateChange((event,session)=>{
    if((event==='TOKEN_REFRESHED'||event==='SIGNED_IN')&&nativeTrackingActive&&session)setTimeout(()=>syncNativeCredentials(session).catch(()=>{}),0);
  });
  async function refreshSharedDataFromCloud(coupleId){
    if(!currentUser||coupleId!==currentCoupleId||syncTimer)return;
    try{
      const {data,error}=await supabase.from('couple_data').select('payload,updated_at,updated_by').eq('couple_id',coupleId).maybeSingle();
      if(error)throw error;
      const stamp=data?.updated_at?Date.parse(data.updated_at):0;
      if(data?.payload&&stamp>lastCloudUpdatedAt+5&&data.updated_by!==currentUser.id){
        state=mergeState(data.payload);lastCloudUpdatedAt=stamp;cachePairState();render();
        toast('Aktivitas pasangan diperbarui ♡');
      }
    }catch(error){console.warn('Together shared-data fallback:',error.message||error)}
  }
  function startSharedDataFallback(coupleId){
    if(sharedDataPollTimer)clearInterval(sharedDataPollTimer);
    sharedDataPollTimer=setInterval(()=>refreshSharedDataFromCloud(coupleId),18000);
  }
  function startLocationSync(coupleId){
    if(locationChannel){supabase.removeChannel(locationChannel);locationChannel=null}
    if(locationPollTimer){clearInterval(locationPollTimer);locationPollTimer=null}
    locationSchemaWarned=false;
    locationChannel=supabase.channel('together-locations-'+coupleId)
      .on('postgres_changes',{event:'*',schema:'public',table:'couple_locations',filter:'couple_id=eq.'+coupleId},payload=>{
        const row=payload.new;
        if(row&&(row.role==='A'||row.role==='B')){
          liveLocations[row.role]=row;
          renderLiveLocations();
        }
      })
      .subscribe(status=>{
        if(status==='CHANNEL_ERROR'||status==='TIMED_OUT')toast('Realtime lokasi belum tersambung. Memeriksa pembaruan berkala.');
      });
    refreshLiveLocations();
    locationPollTimer=setInterval(refreshLiveLocations,15000);
  }
  function stopLocationRealtime(){
    if(locationChannel){supabase.removeChannel(locationChannel);locationChannel=null}
    if(locationPollTimer){clearInterval(locationPollTimer);locationPollTimer=null}
  }
  function distanceKm(lat1,lon1,lat2,lon2){
    const toRad=value=>value*Math.PI/180;
    const dLat=toRad(lat2-lat1),dLon=toRad(lon2-lon1);
    const a=Math.sin(dLat/2)**2+Math.cos(toRad(lat1))*Math.cos(toRad(lat2))*Math.sin(dLon/2)**2;
    return 6371*2*Math.atan2(Math.sqrt(a),Math.sqrt(1-a));
  }
  function measuredSpeed(coords,timestamp,previous){
    if(Number.isFinite(coords.speed)&&coords.speed>=0)return coords.speed*3.6;
    if(!previous||!previous.measuredAt)return null;
    const seconds=(timestamp-previous.measuredAt)/1000;
    if(seconds<2||seconds>120)return null;
    const km=distanceKm(previous.latitude,previous.longitude,coords.latitude,coords.longitude);
    if(km<0.008)return 0;
    const speed=km/seconds*3600;
    return Number.isFinite(speed)&&speed<=260?speed:null;
  }
  function enqueueLocationWrite(fix,isSharing){
    if(!fix||!currentUser||!currentCoupleId||!activeRole)return Promise.resolve(false);
    const values={
      user_id:currentUser.id,
      couple_id:currentCoupleId,
      role:activeRole,
      latitude:Number(fix.latitude),
      longitude:Number(fix.longitude),
      accuracy_m:Number.isFinite(fix.accuracy_m)?fix.accuracy_m:null,
      speed_kmh:isSharing&&Number.isFinite(fix.speed_kmh)?fix.speed_kmh:null,
      heading_deg:Number.isFinite(fix.heading_deg)?fix.heading_deg:null,
      is_sharing:!!isSharing
    };
    locationWriteChain=locationWriteChain.then(async()=>{
      const row={...values,updated_at:new Date().toISOString()};
      const {error}=await supabase.from('couple_locations').upsert(row,{onConflict:'user_id'});
      if(error)throw error;
      liveLocations[row.role]=row;
      lastLocationWriteAt=Date.now();
      renderLiveLocations();
      return true;
    }).catch(error=>{
      if(!locationSchemaWarned){
        locationSchemaWarned=true;
        toast('Lokasi belum tersimpan. Jalankan supabase/location-live.sql di Supabase SQL Editor. '+(error.message||''));
      }
      return false;
    });
    return locationWriteChain;
  }
  async function stopLocationSharing(silent,clearPreference){
    const nativeKey=nativeLocationPreferenceKey();
    let nativeWasRequested=nativeTrackingActive;
    try{nativeWasRequested=nativeWasRequested||(nativeKey&&localStorage.getItem(nativeKey)==='1')}catch(error){}
    if(clearPreference)setLocationPreference(false);
    if(isAndroidNative()&&nativeWasRequested){
      try{await window.TogetherNative.TogetherLocation.stopTracking()}catch(error){toast('Tidak dapat menghentikan layanan lokasi: '+(error.message||''));}
      nativeTrackingActive=false;if(nativeStatusTimer){clearInterval(nativeStatusTimer);nativeStatusTimer=null}renderLiveLocations();
      if(!silent)toast('Berbagi lokasi Android telah dimatikan.');
      return;
    }
    if(watchId!==null&&navigator.geolocation){navigator.geolocation.clearWatch(watchId);watchId=null}
    if(locationHeartbeatTimer){clearInterval(locationHeartbeatTimer);locationHeartbeatTimer=null}
    const last=lastLocalFix||liveLocations[activeRole];
    if(last&&currentCoupleId&&currentUser)await enqueueLocationWrite(last,false);
    renderLiveLocations();
    if(!silent)toast('Berbagi lokasi dimatikan. Pin pasangan akan berubah menjadi kuning.');
  }
  function startLocationSharing(isResume){
    if(!currentCoupleId||!activeRole)return toast('Hubungkan akun dengan pasangan terlebih dahulu.');
    if(isAndroidNative()){startNativeLocationSharing(!!isResume);return;}
    if(!isResume)setLocationPreference(true);
    if(!navigator.geolocation)return toast('Browser ini tidak mendukung akses GPS.');
    if(!window.isSecureContext)return toast('Lokasi memerlukan koneksi HTTPS yang aman.');
    document.getElementById('locationStatus').textContent='Meminta izin GPS...';
    try{
      watchId=navigator.geolocation.watchPosition(position=>{
        const coords=position.coords;
        const measuredAt=position.timestamp||Date.now();
        const speed=measuredSpeed(coords,measuredAt,lastLocalFix);
        const fix={
          latitude:coords.latitude,
          longitude:coords.longitude,
          accuracy_m:coords.accuracy,
          speed_kmh:speed,
          heading_deg:Number.isFinite(coords.heading)?coords.heading:null,
          measuredAt:measuredAt
        };
        lastLocalFix=fix;
        liveLocations[activeRole]={...fix,user_id:currentUser.id,couple_id:currentCoupleId,role:activeRole,is_sharing:true,updated_at:new Date().toISOString()};
        renderLiveLocations();
        if(Date.now()-lastLocationWriteAt>=5000)enqueueLocationWrite(fix,true);
      },async error=>{
        const message=error&&error.message?error.message:'Lokasi tidak dapat diakses.';
        await stopLocationSharing(true,true);
        document.getElementById('locationStatus').textContent='GPS tidak tersedia: '+message;
        toast('Periksa izin lokasi dan pengaturan GPS perangkat.');
      },{enableHighAccuracy:true,maximumAge:5000,timeout:20000});
      if(locationHeartbeatTimer)clearInterval(locationHeartbeatTimer);
      locationHeartbeatTimer=setInterval(()=>{
        if(watchId!==null&&lastLocalFix)enqueueLocationWrite(lastLocalFix,true);
      },25000);
      document.getElementById('locationStatus').textContent='Menunggu koordinat GPS pertama...';
    }catch(error){
      watchId=null;
      renderLiveLocations();
      toast('Gagal memulai GPS: '+(error.message||'Kesalahan perangkat.'));
    }
  }
  async function toggleLocationSharing(){
    if(isLocationSharingActive())await stopLocationSharing(false,true);
    else startLocationSharing(false);
  }
  document.addEventListener('visibilitychange',()=>{
    if(!document.hidden&&currentCoupleId){
      refreshLiveLocations();
      if(currentCoupleId)refreshSharedDataFromCloud(currentCoupleId);
      if(watchId!==null&&lastLocalFix)enqueueLocationWrite(lastLocalFix,true);
    }
  });
  window.addEventListener('focus',()=>{if(currentCoupleId){refreshLiveLocations();refreshSharedDataFromCloud(currentCoupleId)}});
  window.addEventListener('resize',()=>{
    if(liveMap&&document.getElementById('page-together').classList.contains('active'))setTimeout(()=>liveMap.invalidateSize(),120);
  });

  function currentQ(){const n=Math.floor(new Date(todayKey()).getTime()/86400000);return questions[((n%questions.length)+questions.length)%questions.length]}

  const authGate=document.getElementById('authGate');
  const authForm=document.getElementById('authForm');
  const pairPanel=document.getElementById('pairPanel');
  function authMessage(message,isError=false){const node=document.getElementById('authMessage');node.textContent=message||'';node.style.color=isError?'#a05c53':'#8b6c66'}
  function authBusy(busy){document.getElementById('authSubmit').disabled=busy;document.getElementById('createPairBtn').disabled=busy}
  function setAuthMode(mode){
    authMode=mode;
    document.getElementById('authHeading').textContent=mode==='signup'?'Create your account.':'A little space for two.';
    document.getElementById('authDescription').textContent=mode==='signup'?'Buat akun pribadi terlebih dahulu. Setelah itu, hubungkan hanya dengan satu akun pasangan.':'Masuk untuk membuka ruang Together yang telah dipasangkan dengan pasanganmu.';
    document.getElementById('authSubmit').textContent=mode==='signup'?'Create account':'Sign in';
    document.getElementById('authModeToggle').textContent=mode==='signup'?'Sudah punya akun? Sign in':'Belum punya akun? Daftar';
    document.getElementById('authPassword').autocomplete=mode==='signup'?'new-password':'current-password';
    authMessage('');
  }
  function showGate(message=''){
    if(realtimeChannel){supabase.removeChannel(realtimeChannel);realtimeChannel=null}
    if(pairingChannel){supabase.removeChannel(pairingChannel);pairingChannel=null}
    stopLocationRealtime();
    if(watchId!==null&&navigator.geolocation){navigator.geolocation.clearWatch(watchId);watchId=null}
    if(locationHeartbeatTimer){clearInterval(locationHeartbeatTimer);locationHeartbeatTimer=null}
    liveLocations={A:null,B:null};lastLocalFix=null;lastLocationWriteAt=0;locationResumeAttempted=false;
    Object.values(liveMarkers).forEach(marker=>{if(liveMap)liveMap.removeLayer(marker)});liveMarkers={};
    currentUser=null;currentCoupleId=null;activeRole=null;
    document.getElementById('appShell').classList.remove('unlocked');
    authForm.hidden=false;pairPanel.hidden=true;
    document.getElementById('createPairBtn').hidden=true;
    document.getElementById('joinForm').hidden=true;
    document.getElementById('pairDivider').hidden=true;
    document.getElementById('inviteCodeBox').hidden=true;
    authGate.hidden=false;
    authMessage(message);
    setAuthMode('signin');
  }
  function displayInvite(code,expiry){
    lastInviteCode=code;
    document.getElementById('inviteCode').textContent=code;
    document.getElementById('inviteExpiry').textContent='Berlaku sampai '+new Date(expiry).toLocaleString('id-ID')+'. Gunakan satu kali.';
    document.getElementById('inviteCodeBox').hidden=false;
  }
  async function activatePair(coupleId,role,members){
    currentCoupleId=coupleId;activeRole=role;
    const {data:row,error}=await supabase.from('couple_data').select('payload,updated_at').eq('couple_id',coupleId).maybeSingle();
    if(error){authMessage('Gagal membuka data bersama: '+error.message,true);return}
    lastCloudUpdatedAt=row?.updated_at?Date.parse(row.updated_at):0;
    state=row?.payload&&Object.keys(row.payload).length?mergeState(row.payload):defaults();
    if(!row){
      const {error:insertError}=await supabase.from('couple_data').insert({couple_id:coupleId,payload:state,updated_by:currentUser.id});
      if(insertError&&insertError.code!=='23505'){authMessage('Gagal menyiapkan ruang: '+insertError.message,true);return}
      if(insertError?.code==='23505'){
        const retry=await supabase.from('couple_data').select('payload').eq('couple_id',coupleId).single();
        if(retry.error){authMessage('Gagal memuat ruang: '+retry.error.message,true);return}
        state=mergeState(retry.data.payload);
      }
    }
    cachePairState();
    document.getElementById('depositBy').value=role;
    document.getElementById('memoryBy').value=role;
    document.getElementById('depositBy').disabled=true;
    document.getElementById('memoryBy').disabled=true;
    document.getElementById('memoryDate').value=todayKey();
    authGate.hidden=true;
    document.getElementById('appShell').classList.add('unlocked');
    document.getElementById('modePill').textContent='● Private synced';
    render();
    if(sharedDataPollTimer){clearInterval(sharedDataPollTimer);sharedDataPollTimer=null}
    if(realtimeChannel)supabase.removeChannel(realtimeChannel);
    realtimeChannel=supabase.channel('together-data-'+coupleId)
      .on('postgres_changes',{event:'*',schema:'public',table:'couple_data',filter:'couple_id=eq.'+coupleId},payload=>{
        if(payload.eventType==='DELETE')return;
        if(payload.new?.updated_at)lastCloudUpdatedAt=Math.max(lastCloudUpdatedAt,Date.parse(payload.new.updated_at)||0);
        if(payload.new?.updated_by===currentUser?.id)return;
        if(payload.new?.payload){
          state=mergeState(payload.new.payload);
          cachePairState();render();
          document.dispatchEvent(new CustomEvent('together:partner-update',{detail:{event:'shared-data'}}));
          toast('Data pasangan tersinkron 💗');
        }
      }).subscribe(status=>{
        if(status==='SUBSCRIBED')console.info('Together shared-data realtime connected.');
        if(status==='CHANNEL_ERROR'||status==='TIMED_OUT')toast('Realtime belum tersambung. Sinkronisasi otomatis akan mencoba kembali.');
      });
    startSharedDataFallback(coupleId);
    locationResumeAttempted=false;
    startLocationSync(coupleId);
    resumeLocationIfPermitted();
  }
  async function refreshPairStatus(user){
    if(!user)return;
    currentUser=user;
    authForm.hidden=true;pairPanel.hidden=false;authGate.hidden=false;
    document.getElementById('createPairBtn').hidden=true;
    document.getElementById('joinForm').hidden=true;
    document.getElementById('pairDivider').hidden=true;
    document.getElementById('inviteCodeBox').hidden=true;
    authMessage('');
    const {data:membership,error}=await supabase.from('couple_members')
      .select('couple_id,role').eq('user_id',user.id).maybeSingle();
    if(error){authMessage('Tidak dapat memeriksa keanggotaan: '+error.message,true);return}
    if(!membership){
      if(pairingChannel){supabase.removeChannel(pairingChannel);pairingChannel=null}
      document.getElementById('pairStatus').textContent='Akunmu belum terhubung ke ruang mana pun. Buat ruang baru sebagai Partner A, atau masukkan kode undangan dari pasangan sebagai Partner B.';
      document.getElementById('createPairBtn').textContent='Buat ruang berdua';
      document.getElementById('createPairBtn').hidden=false;
      document.getElementById('joinForm').hidden=false;
      return;
    }
    const {data:members,error:membersError}=await supabase.from('couple_members')
      .select('user_id,role').eq('couple_id',membership.couple_id);
    if(membersError){authMessage('Tidak dapat memeriksa pasangan: '+membersError.message,true);return}
    if((members||[]).length>=2){
      await activatePair(membership.couple_id,membership.role,members);
      return;
    }
    currentCoupleId=membership.couple_id;activeRole=membership.role;
    document.getElementById('pairStatus').textContent='Kamu terdaftar sebagai Partner '+membership.role+'. Ruang ini masih menunggu satu akun pasangan. Bagikan kode undangan yang dibuat di bawah. Kode hanya berlaku 30 menit dan hanya dapat digunakan sekali.';
    document.getElementById('createPairBtn').textContent='Buat kode undangan';
    document.getElementById('createPairBtn').hidden=membership.role!=='A';
    if(!pairingChannel){
      pairingChannel=supabase.channel('together-pair-'+membership.couple_id)
        .on('postgres_changes',{event:'INSERT',schema:'public',table:'couple_members',filter:'couple_id=eq.'+membership.couple_id},()=>refreshPairStatus(currentUser))
        .subscribe();
    }
  }
  async function createOrInvite(){
    if(!currentUser)return;
    authBusy(true);authMessage('Menyiapkan ruang dan kode undangan...');
    try{
      const {data,error}=await supabase.rpc(currentCoupleId?'create_pairing_invite':'create_couple_with_invite');
      if(error)throw error;
      const result=Array.isArray(data)?data[0]:data;
      if(!result?.invite_code)throw new Error('Supabase tidak mengembalikan kode undangan.');
      if(result.couple_id)currentCoupleId=result.couple_id;
      displayInvite(result.invite_code,result.expires_at);
      await refreshPairStatus(currentUser);
      displayInvite(result.invite_code,result.expires_at);
      authMessage('Kode undangan berhasil dibuat. Kirim kode ini hanya kepada pasanganmu.');
    }catch(error){authMessage(error.message||'Tidak dapat membuat kode undangan.',true)}
    finally{authBusy(false)}
  }
  async function joinWithCode(event){
    event.preventDefault();
    const code=document.getElementById('joinCode').value.trim().toUpperCase();
    if(!code)return authMessage('Masukkan kode undangan terlebih dahulu.',true);
    const button=event.submitter||document.querySelector('#joinForm button[type="submit"]');
    if(button)button.disabled=true;
    authMessage('Memeriksa dan menggunakan kode undangan...');
    const {data,error}=await supabase.rpc('accept_pairing_invite',{p_code:code});
    if(error){authMessage(error.message,true);if(button)button.disabled=false;return}
    document.getElementById('joinCode').value='';
    authMessage('Berhasil terhubung. Membuka ruang bersama...');
    await refreshPairStatus(currentUser);
    if(button)button.disabled=false;
  }
  async function restoreNativeSessionBeforeAuth(){
    if(!isAndroidNative())return;
    try{
      const tracking=await window.TogetherNative.TogetherLocation.isTracking();
      if(!tracking?.running)return;
      const saved=await window.TogetherNative.TogetherLocation.getSession();
      if(saved?.accessToken&&saved?.refreshToken){
        const restored=await supabase.auth.setSession({access_token:saved.accessToken,refresh_token:saved.refreshToken});
        if(restored.error)console.warn('Together native session restore:',restored.error.message);
      }
    }catch(error){console.warn('Together native session restore failed:',error?.message||error)}
  }
  async function bootstrapAuth(){
    await restoreNativeSessionBeforeAuth();
    const {data,error}=await supabase.auth.getSession();
    if(error){showGate('Tidak dapat memulihkan sesi: '+error.message);return}
    if(data.session?.user){await refreshPairStatus(data.session.user)}
    else showGate();
  }
  authForm.addEventListener('submit',async event=>{
    event.preventDefault();
    const email=document.getElementById('authEmail').value.trim();
    const password=document.getElementById('authPassword').value;
    authBusy(true);authMessage(authMode==='signup'?'Membuat akun...':'Memeriksa akun...');
    try{
      if(authMode==='signup'){
        const emailRedirectTo=isAndroidNative()?'https://bimocahyor.github.io/together-app/':(window.location.origin+window.location.pathname);
        const {data,error}=await supabase.auth.signUp({email,password,options:{emailRedirectTo}});
        if(error)throw error;
        if(data.session?.user)await refreshPairStatus(data.session.user);
        else authMessage('Akun berhasil dibuat. Buka email untuk konfirmasi, lalu kembali ke Together dan sign in.');
      }else{
        const {data,error}=await supabase.auth.signInWithPassword({email,password});
        if(error)throw error;
        await refreshPairStatus(data.user);
      }
    }catch(error){authMessage(error.message||'Autentikasi gagal.',true)}
    finally{authBusy(false)}
  });
  document.getElementById('authModeToggle').addEventListener('click',()=>setAuthMode(authMode==='signin'?'signup':'signin'));
  document.getElementById('createPairBtn').addEventListener('click',createOrInvite);
  document.getElementById('joinForm').addEventListener('submit',joinWithCode);
  document.getElementById('copyInviteBtn').addEventListener('click',async()=>{
    try{await navigator.clipboard.writeText(lastInviteCode);authMessage('Kode undangan disalin.')}
    catch{authMessage('Salin kode undangan secara manual.')}
  });
  async function signOut(){
    await stopLocationSharing(true,true);
    stopLocationRealtime();
    await supabase.auth.signOut();
    showGate('Kamu sudah keluar dari akun.');
  }
  document.getElementById('logoutBtn').addEventListener('click',signOut);
  document.getElementById('gateSignOutBtn').addEventListener('click',signOut);

  const items=[['meal','Sudah makan?','Jaga energi dan jangan lupa makan.'],['prayer','Sudah ibadah?','Luangkan waktu untuk hal yang bermakna.'],['water','Minum air putih','Jangan lupa menjaga tubuh.'],['rest','Istirahat cukup','Berikan dirimu waktu untuk beristirahat.']];
  function checks(role=activeRole||'A'){
    const key=todayKey();
    const raw=state.checkins[key];
    if(!raw||typeof raw!=='object')state.checkins[key]={};
    const day=state.checkins[key];
    const isRoleShape=['A','B'].some(k=>day[k]&&typeof day[k]==='object'&&!Array.isArray(day[k]));
    if(!isRoleShape&&Object.keys(day).length)state.checkins[key]={[activeRole||'A']:{...day}};
    state.checkins[key][role]=state.checkins[key][role]||{};
    return state.checkins[key][role];
  }
  function total(){return (state.goal.entries||[]).reduce((s,x)=>s+Number(x.amount||0),0)}
  function renderChecks(target){
    document.getElementById(target).innerHTML=['A','B'].map(role=>{
      const c=checks(role),mine=role===activeRole;
      return '<div class="check-person-group"><div class="check-person-title">'+esc(state.names[role]||('Partner '+role))+(mine?' · Kamu':' · Pasangan')+'</div>'+items.map(([id,name,hint])=>'<div class="check-row"><button class="checkmark '+(c[id]?'done':'')+'" data-check="'+id+'" data-role="'+role+'" '+(mine?'':'disabled')+' aria-label="Toggle '+name+'">'+(c[id]?'✓':'')+'</button><div><div class="check-name">'+name+'</div><div class="check-hint">'+hint+'</div></div><span class="push muted" style="font-size:9px">'+(c[id]?'Done':'Today')+'</span></div>').join('')+'</div>';
    }).join('');
  }
  const moodLabels={happy:['☺','Bahagia'],calm:['☁','Tenang'],tired:['☾','Lelah'],sad:['☹','Sedih'],stressed:['〰','Terbebani']};
  function todayMoods(){
    const raw=state.moods[todayKey()];
    if(typeof raw==='string')return {[activeRole||'A']:raw};
    return raw&&typeof raw==='object'?raw:{};
  }
  function renderMoods(){
    const moods=todayMoods(),mine=moods[activeRole],partnerRole=activeRole==='A'?'B':'A',partner=moods[partnerRole];
    document.querySelectorAll('.mood').forEach(b=>b.classList.toggle('selected',b.dataset.mood===mine));
    document.getElementById('moodDate').textContent=new Date().toLocaleDateString('id-ID',{day:'numeric',month:'short'});
    const panel=document.getElementById('partnerMood');
    if(panel)panel.innerHTML=partner
      ? '<div class="partner-mood-card"><span class="partner-mood-emoji">'+(moodLabels[partner]?.[0]||'♡')+'</span><div><small>MOOD '+esc(state.names[partnerRole]||('Partner '+partnerRole))+'</small><strong>'+(moodLabels[partner]?.[1]||esc(partner))+'</strong><span>Terakhir diperbarui hari ini</span></div><span class="mood-heart">♥</span></div>'
      : '<div class="partner-mood-empty">Mood pasangan belum dibagikan hari ini. Beri ruang, tanyakan kabarnya dengan lembut. ♡</div>';
  }
  function renderKindNotes(){
    const panel=document.getElementById('kindNotesList');
    if(!panel)return;
    const notes=Array.isArray(state.kindNotes)?state.kindNotes:[];
    panel.innerHTML=notes.length?notes.slice().reverse().slice(0,12).map(note=>{
      const author=note.by||'A';
      const date=note.date?new Date(note.date+'T00:00:00').toLocaleDateString('id-ID',{day:'numeric',month:'short'}):'Baru saja';
      return '<article class="kind-note-item"><span class="kind-note-heart">♡</span><div><p>'+esc(note.text||'')+'</p><small>'+esc(state.names[author]||('Partner '+author))+' · '+esc(date)+'</small></div></article>';
    }).join(''):'<div class="partner-mood-empty">Belum ada pesan kecil. Tinggalkan satu kalimat hangat untuk pasanganmu. ♡</div>';
  }
  function renderAnswers(){const a=state.answers[todayKey()]||{};document.getElementById('answers').innerHTML=['A','B'].map(k=>a[k]?'<div class="answer-card"><strong>'+esc(state.names[k])+' · TODAY</strong><p>'+esc(a[k])+'</p></div>':'').join('')}
  function renderChoices(){
    const node=document.getElementById('choiceResult');
    if(!node)return;
    const raw=state.choices[todayKey()];
    const choices=typeof raw==='string'?{[activeRole||'A']:raw}:(raw||{});
    const mine=choices[activeRole],partnerRole=activeRole==='A'?'B':'A',partner=choices[partnerRole];
    node.innerHTML=mine||partner
      ? '<div class="choice-pair"><span>'+(mine?'Pilihanmu: <b>'+esc(mine)+'</b>':'Kamu belum memilih')+'</span><span>'+(partner?'Pilihan '+esc(state.names[partnerRole])+': <b>'+esc(partner)+'</b>':'Menunggu pilihan pasangan ♡')+'</span></div>'
      : 'Pilih jawabanmu, lalu pasanganmu bisa ikut memilih.';
  }
  function renderSavings(){const sum=total(),goal=state.goal;const pct=goal.target?Math.min(100,sum/goal.target*100):0;document.getElementById('goalNameTop').textContent=(goal.name||'OUR GOAL').toUpperCase();document.getElementById('savingTotal').textContent=money(sum);document.getElementById('goalProgressText').textContent=money(sum)+' terkumpul';document.getElementById('goalPercent').textContent=pct.toFixed(1)+'%';document.getElementById('goalProgressBar').style.width=pct+'%';document.getElementById('statSaving').textContent=money(sum);document.getElementById('transactions').innerHTML=goal.entries.length?goal.entries.slice().reverse().slice(0,7).map(x=>'<div class="transaction"><div class="transaction-icon">＋</div><div><strong>'+esc(x.note||'Kontribusi tabungan')+'</strong><small>'+esc(state.names[x.by]||x.by)+' · '+new Date(x.date).toLocaleDateString('id-ID',{day:'numeric',month:'short',year:'numeric'})+'</small></div><div class="money">+'+money(x.amount)+'</div></div>').join(''):'<div class="empty"><b>Belum ada kontribusi</b>Catat setoran pertama kalian di sini.</div>'}
  function renderMemories(){const arr=state.memories||[];document.getElementById('memoryCount').textContent=arr.length+' moments';document.getElementById('statMemories').textContent=arr.length;document.getElementById('memoryList').innerHTML=arr.length?arr.slice().reverse().map(x=>{const d=new Date(x.date+'T00:00:00');return '<div class="memory"><div class="memory-date"><b>'+d.getDate()+'</b><small>'+d.toLocaleDateString('id-ID',{month:'short'})+'</small></div><div><strong>'+esc(x.title)+'</strong><p>'+esc(x.body||'')+'</p><small class="muted" style="font-size:9px">Saved by '+esc(state.names[x.by]||x.by)+'</small></div></div>'}).join(''):'<div class="empty"><b>Your story starts here.</b>Simpan momen pertama yang ingin kalian ingat.</div>'}
  function render(){document.documentElement.style.setProperty('--accent',state.theme||'#a47e78');document.documentElement.style.setProperty('--accent-soft',hexMix(state.theme||'#a47e78'));document.body.classList.toggle('dark',!!state.dark);if(state.dark){document.documentElement.style.setProperty('--bg','#222321');document.documentElement.style.setProperty('--surface','#2c2d2a');document.documentElement.style.setProperty('--surface2','#383936');document.documentElement.style.setProperty('--ink','#f1eee8');document.documentElement.style.setProperty('--muted','#aaa79f');document.documentElement.style.setProperty('--line','#41423e')}else{document.documentElement.style.setProperty('--bg','#f7f5f1');document.documentElement.style.setProperty('--surface','#fff');document.documentElement.style.setProperty('--surface2','#f2efea');document.documentElement.style.setProperty('--ink','#282724');document.documentElement.style.setProperty('--muted','#88847d');document.documentElement.style.setProperty('--line','#e9e5de')}
    const d=new Date();document.getElementById('today').textContent=d.toLocaleDateString('id-ID',{weekday:'long',day:'numeric',month:'long',year:'numeric'});document.getElementById('avatarA').textContent=(state.names.A||'A').slice(0,1).toUpperCase();document.getElementById('avatarB').textContent=(state.names.B||'B').slice(0,1).toUpperCase();document.getElementById('daysTogether').textContent=state.relationshipDate?Math.max(0,Math.floor((Date.now()-new Date(state.relationshipDate+'T00:00:00').getTime())/86400000)):'♡';document.getElementById('heroTitle').textContent=(state.names.A||'You')+' & '+(state.names.B||'Partner');document.getElementById('heroSubtitle').textContent='Another day to make something beautiful together.';document.getElementById('homeQuestion').textContent=currentQ();document.getElementById('dailyQuestion').textContent=currentQ();document.getElementById('statCheckin').textContent=Object.values(checks()).filter(Boolean).length+'/4';renderChecks('checkList');renderChecks('homeChecks');renderMoods();renderKindNotes();renderAnswers();renderChoices();renderSavings();renderMemories();document.getElementById('profileForm').elements.nameA.value=state.names.A||'';document.getElementById('profileForm').elements.nameB.value=state.names.B||'';document.getElementById('relationshipDate').value=state.relationshipDate||'';document.getElementById('customColor').value=state.theme||'#a47e78';document.getElementById('darkMode').checked=!!state.dark;document.getElementById('themes').querySelectorAll('.swatch').forEach(b=>b.classList.toggle('selected',b.dataset.color.toLowerCase()===(state.theme||'').toLowerCase()));renderLiveLocations();}
  function hexMix(h){try{const v=h.replace('#','');const r=parseInt(v.slice(0,2),16),g=parseInt(v.slice(2,4),16),b=parseInt(v.slice(4,6),16);return 'rgba('+r+','+g+','+b+',.13)'}catch{return '#f2e8e5'}}
  function go(page){document.querySelectorAll('.page').forEach(p=>p.classList.toggle('active',p.id==='page-'+page));document.querySelectorAll('[data-page]').forEach(b=>b.classList.toggle('active',b.dataset.page===page));window.scrollTo({top:0,behavior:'smooth'});if(page==='together')setTimeout(()=>{ensureLiveMap();if(liveMap)liveMap.invalidateSize();renderLiveLocations()},180)}
  document.addEventListener('click',e=>{const n=e.target.closest('[data-page],[data-go]');if(n){go(n.dataset.page||n.dataset.go);return}const c=e.target.closest('[data-check]');if(c){const role=c.dataset.role||activeRole;if(role!==activeRole)return;const id=c.dataset.check;checks(role)[id]=!checks(role)[id];save();return}const m=e.target.closest('[data-mood]');if(m){const day=todayMoods();day[activeRole||'A']=m.dataset.mood;state.moods[todayKey()]=day;save();toast('Mood kamu sudah dibagikan ke pasangan ♡');return}const ch=e.target.closest('[data-choice]');if(ch){const raw=state.choices[todayKey()];const day=raw&&typeof raw==='object'?raw:{};day[activeRole||'A']=ch.dataset.choice;state.choices[todayKey()]=day;save();toast('Pilihanmu sudah dibagikan ♡');return}});
  document.getElementById('saveAnswer').addEventListener('click',()=>{const input=document.getElementById('answerInput');if(!input.value.trim())return toast('Tulis jawabanmu terlebih dahulu.');state.answers[todayKey()]=state.answers[todayKey()]||{};const by=activeRole;state.answers[todayKey()][by]=input.value.trim();input.value='';save();toast('Jawabanmu sudah dibagikan ke pasangan ♡')});
  document.getElementById('saveKind').addEventListener('click',()=>{const v=document.getElementById('kindNote').value.trim();if(!v)return toast('Tulis pesan kecil terlebih dahulu.');state.kindNotes.push({id:(globalThis.crypto?.randomUUID?.()||('note-'+Date.now()+'-'+Math.random().toString(16).slice(2))),text:v,date:todayKey(),by:activeRole||'A'});document.getElementById('kindNote').value='';save();toast('Pesan kecil terkirim ke pasangan ♡')});
  document.getElementById('depositBy').addEventListener('change',e=>{});
  document.getElementById('depositForm').addEventListener('submit',e=>{e.preventDefault();const amount=Number(document.getElementById('depositAmount').value);if(!Number.isFinite(amount)||amount<=0)return toast('Masukkan nominal yang benar.');state.goal.entries.push({amount,by:document.getElementById('depositBy').value,note:document.getElementById('depositNote').value.trim(),date:new Date().toISOString()});e.target.reset();save();toast('Kontribusi berhasil dicatat.')});
  document.getElementById('goalForm').addEventListener('submit',e=>{e.preventDefault();const name=document.getElementById('goalName').value.trim(),target=Number(document.getElementById('goalTarget').value);if(!name||target<=0)return toast('Lengkapi nama dan target.');state.goal.name=name;state.goal.target=target;e.target.reset();save();toast('Target bersama diperbarui.')});
  document.getElementById('memoryForm').addEventListener('submit',e=>{e.preventDefault();const title=document.getElementById('memoryTitle').value.trim();if(!title)return toast('Isi judul kenangan.');state.memories.push({title,body:document.getElementById('memoryBody').value.trim(),date:document.getElementById('memoryDate').value||todayKey(),by:document.getElementById('memoryBy').value});e.target.reset();document.getElementById('memoryDate').value=todayKey();save();toast('Memory saved.')});
  document.getElementById('profileForm').addEventListener('submit',e=>{e.preventDefault();state.names.A=document.getElementById('nameA').value.trim()||'You';state.names.B=document.getElementById('nameB').value.trim()||'Partner';state.relationshipDate=document.getElementById('relationshipDate').value;save();toast('Profile updated.')});
  document.getElementById('themes').addEventListener('click',e=>{const b=e.target.closest('[data-color]');if(b){state.theme=b.dataset.color;save()}});
  document.getElementById('customColor').addEventListener('input',e=>{state.theme=e.target.value;save()});
  document.getElementById('darkMode').addEventListener('change',e=>{state.dark=e.target.checked;save()});
  document.getElementById('locationBtn').addEventListener('click',toggleLocationSharing);
  document.getElementById('exportData').addEventListener('click',()=>{const blob=new Blob([JSON.stringify(state,null,2)],{type:'application/json'}),url=URL.createObjectURL(blob),a=document.createElement('a');a.href=url;a.download='together-demo-backup.json';a.click();URL.revokeObjectURL(url)});
  document.getElementById('resetData').addEventListener('click',()=>{if(confirm('Hapus dan reset seluruh data bersama untuk kedua pasangan? Tindakan ini memengaruhi kedua perangkat.')){state=defaults();save();toast('Data bersama berhasil direset.')}});
  bootstrapAuth();
  if('serviceWorker' in navigator && location.protocol.startsWith('http') && !isAndroidNative())window.addEventListener('load',()=>navigator.serviceWorker.register('./sw.js').catch(()=>{}));
})();