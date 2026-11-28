window.api = window.solrallyArkiv;

// Neon leaderboard live update helper
api.updateLeaderboard = function(track) {
  track = track || 'Track';
  return api.initSql().then(function(ok) {
    if(ok && api.sql) {
      return api.sql`SELECT player, kart, lap_time_ms FROM race_results WHERE track = ${track} AND player IS NOT NULL AND lower(trim(player)) NOT IN ('guest', 'anonymous', 'anon', '') ORDER BY lap_time_ms ASC LIMIT 100`
        .then(function(rows) {
          return (rows || []).filter(function(e) { return e.player && !/^(guest|anonymous|anon)$/i.test(String(e.player).trim()); }).map(function(e) {
            return e.player + '  |  ' + (e.kart || 'Kart') + '  |  ' + api.fmtTime(e.lap_time_ms);
          });
        });
    } else {
      return Promise.resolve([]);
    }
  });
};

globalThis.updateLeaderboard = function(track) {
  api.updateLeaderboard(track).then(function(lines) {
    const lb = document.getElementById('leaderboard_list');
    if(!lb) return;
    lb.innerHTML = '';
    if(lines.length === 0) {
      lb.textContent = 'Coming Soon';
      return;
    }
    lines.forEach(function(line) {
      const li = document.createElement('li');
      li.textContent = line;
      lb.appendChild(li);
    });
  });
};
