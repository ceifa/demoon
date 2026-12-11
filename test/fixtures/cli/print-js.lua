print({ 1, 2 } ~= nil, Map.new({ { 'a', 1 } }), Promise.resolve(1))
print(Error.create('boom'))
print(null, nil)
