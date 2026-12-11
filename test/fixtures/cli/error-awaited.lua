local task = async(function()
    error("inside the task")
end)

task():await()
