const COSMETIC_STYLES = {
  avatar_gold: { bg: 'bg-yellow-400', text: 'text-yellow-900', ring: 'ring-2 ring-yellow-500', emoji: '👑' },
  frame_legend: { bg: 'bg-purple-100', text: 'text-purple-700', ring: 'ring-4 ring-purple-400', emoji: '⭐' },
  title_hero: { bg: 'bg-red-100', text: 'text-red-700', ring: 'ring-2 ring-red-400', emoji: '🏅' },
}

// Аватар пользователя: загруженное фото (file:...), косметический предмет
// (cosmetic:<code>) или буква ника по умолчанию.
export default function Avatar({ user, sizeClass = 'w-8 h-8 text-sm', imgClass = 'w-full h-full object-cover rounded-full' }) {
  const avatar = user?.avatar || null
  const letter = user?.username ? user.username[0].toUpperCase() : 'U'

  if (avatar && avatar.startsWith('file:') && user?.id) {
    return (
      <div className={`${sizeClass} rounded-full overflow-hidden shrink-0 shadow-sm`}>
        <img src={`/api/profile/avatar/${user.id}`} alt={user.username || 'аватар'} className={imgClass} />
      </div>
    )
  }

  if (avatar && avatar.startsWith('cosmetic:')) {
    const code = avatar.slice('cosmetic:'.length)
    const style = COSMETIC_STYLES[code] || { bg: 'bg-amber-100', text: 'text-amber-700', ring: 'ring-2 ring-amber-400', emoji: '🎨' }
    const fontSize = sizeClass.includes('w-14') ? 'text-2xl' : sizeClass.includes('w-10') || sizeClass.includes('w-12') ? 'text-lg' : 'text-sm'
    return (
      <div className={`${sizeClass} rounded-full ${style.bg} ${style.text} ${style.ring} flex items-center justify-center font-bold shadow-sm relative shrink-0`} title="Косметический аватар">
        <span className={fontSize}>{letter}</span>
        <span className="absolute -top-1 -right-1 text-[10px] leading-none">{style.emoji}</span>
      </div>
    )
  }

  return (
    <div className={`${sizeClass} rounded-full bg-blue-100 flex items-center justify-center text-blue-600 font-bold shadow-sm shrink-0`}>
      {letter}
    </div>
  )
}
