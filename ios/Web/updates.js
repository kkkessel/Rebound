'use strict';
const ReboundUpdates = (() => {
  const repository = 'https://github.com/kkkessel/Rebound';
  const versionPattern = /^(0|[1-9][0-9]{0,7})\.(0|[1-9][0-9]{0,7})\.(0|[1-9][0-9]{0,7})$/;

  function compare(left, right) {
    if (!versionPattern.test(left) || !versionPattern.test(right)) return null;
    const a = left.split('.').map(Number), b = right.split('.').map(Number);
    return Math.sign(a[0] - b[0] || a[1] - b[1] || a[2] - b[2]);
  }

  function inspect(release, installed) {
    const tag = release?.tag_name;
    if (typeof tag !== 'string' || tag[0] !== 'v' || release.draft || release.prerelease) return null;
    const version = tag.slice(1), order = compare(version, installed);
    if (order === null) return null;
    const name = 'Rebound-' + version + '.ipa';
    const expected = repository + '/releases/download/' + tag + '/' + name;
    const asset = Array.isArray(release.assets) && release.assets.find(item =>
      item?.name === name && item.state === 'uploaded' && item.browser_download_url === expected && item.size > 0);
    const notes = typeof release.body === 'string' ? release.body.trim().slice(0, 4000) : '';
    return {version, newer: order > 0, downloadable: !!asset, notes};
  }

  function bind(document, send) {
    const get = id => document.getElementById(id);
    const check = get('checkUpdate'), status = get('updateStatus');
    const details = get('updateDetails'), notes = get('updateNotes');
    const download = get('downloadUpdate'), help = get('updateHelp');
    const installed = get('installedVersion');
    let waiting = false, release = null;
    function show(message) {
      status.hidden = false;
      status.textContent = message;
    }
    function select(result) {
      release = result?.newer ? result : null;
      details.hidden = !release;
      download.hidden = !release?.downloadable;
      help.hidden = download.hidden;
      notes.textContent = release?.notes || 'Описание выпуска отсутствует.';
    }
    check.onclick = () => {
      if (waiting) return;
      waiting = check.disabled = true;
      select(null);
      show('Проверяем GitHub…');
      send('checkUpdate');
    };
    download.onclick = () => {
      if (release?.downloadable) send('downloadUpdate', {version: release.version});
    };
    return {
      receive(type, payload) {
        if (type === 'restore' && versionPattern.test(payload?.version)) installed.textContent = payload.version;
        if (type === 'updateDownloadFailed') {
          show('Не удалось открыть загрузку IPA. Попробуйте ещё раз.');
          return true;
        }
        if (type !== 'updateResult') return false;
        waiting = check.disabled = false;
        if (payload.status !== 200) {
          show(payload.status === 404 ? 'Опубликованных выпусков пока нет.' :
            payload.status === 403 || payload.status === 429 ? 'GitHub временно ограничил запросы. Попробуйте позже.' :
            'Не удалось проверить обновления. Попробуйте ещё раз.');
          return true;
        }
        const result = inspect(payload.release, installed.textContent);
        select(result);
        if (!result) show('Не удалось прочитать данные о выпуске.');
        else if (!result.newer) show('У вас актуальная версия.');
        else show(result.downloadable ? 'Доступна версия ' + result.version + '.' :
          'Доступна версия ' + result.version + '. IPA для неё ещё не загружен.');
        return true;
      }
    };
  }
  return {compare, inspect, bind};
})();
if (typeof module !== 'undefined') module.exports = ReboundUpdates;
