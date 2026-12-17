(() => {
  const jobs=document.querySelector('#freeJobs,#listingJobs');
  if(!jobs)return;
  let timer;
  const observer=new MutationObserver(locate);
  function stop(){
    observer.disconnect();
    clearTimeout(timer);
  }
  function targetId(){
    try{
      const id=decodeURIComponent(location.hash.slice(1));
      return /^job-[a-zA-Z0-9_-]+$/.test(id)?id:'';
    }catch{return '';}
  }
  function locate(){
    const target=document.getElementById(targetId());
    if(!target||!jobs.contains(target))return;
    stop();
    target.scrollIntoView({block:'start',behavior:'instant'});
  }
  function followLink(){
    stop();
    if(!targetId())return;
    // 任务卡片要等接口返回才插入页面，定位一次后交回滚动控制。
    observer.observe(jobs,{childList:true});
    timer=setTimeout(stop,15000);
    locate();
  }
  window.addEventListener('hashchange',followLink);
  followLink();
})();
