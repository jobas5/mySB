// Right after an update, the server can briefly send an old page whose script is
// already gone. Try again a few times instead of showing an empty window.
addEventListener(
  'error',
  function (ev) {
    var el = ev.target
    // Only mySB's own files count, not scripts that a host or an extension adds.
    var address = el && (el.src || el.href)
    if (!address || address.indexOf(location.origin + '/assets/') !== 0) return
    var opened = function () {
      return document.getElementById('root').childElementCount > 0
    }
    if (opened()) return
    var tries = Number(sessionStorage.getItem('mysb-boot') || 0)
    if (tries < 8) {
      sessionStorage.setItem('mysb-boot', tries + 1)
      setTimeout(function () {
        if (!opened()) location.reload()
      }, 1500)
    } else {
      sessionStorage.removeItem('mysb-boot')
      document.getElementById('root').textContent = 'mySB couldn’t load. Your entries are safe on this device. Check your connection and reload the page.'
    }
  },
  true,
)
