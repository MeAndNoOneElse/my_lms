content = open('Settings.jsx', 'r').read()
content = content.replace('            ))}', '            )}')
with open('Settings.jsx', 'w') as f:
    f.write(content)
print('Done')